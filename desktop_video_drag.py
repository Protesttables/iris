"""Copy-only Windows file dragging from the trusted Iris desktop window."""
import os
import threading


class DesktopVideoDragApi:
    def __init__(self, resolve_video, resolve_audio=None):
        self._resolve_video = resolve_video
        self._resolve_audio = resolve_audio
        self._window = None
        self._busy = threading.Lock()

    def drag_video(self, project_id, video_id=None, filename=None):
        return self._drag_file(lambda: self._resolve_video(int(project_id), int(video_id) if video_id is not None else None, filename))

    def drag_audio(self, song_id):
        if self._resolve_audio is None:
            return dict(ok=False, error='Audio dragging is unavailable. Restart Iris.')
        return self._drag_file(lambda: self._resolve_audio(int(song_id)))

    def _drag_file(self, resolve_file):
        if os.name != 'nt' or self._window is None:
            return dict(ok=False, error='File dragging requires the Iris Windows desktop app.')
        if not self._busy.acquire(blocking=False):
            return dict(ok=False, error='A file drag is already active.')
        try:
            # Resolve IDs against the library, never accept an arbitrary local path.
            path = resolve_file()
            native = self._window.native
            if native is None:
                raise RuntimeError('The desktop window is not ready yet.')
            from System import Action
            from System.Collections.Specialized import StringCollection
            from System.Windows.Forms import Control, DataObject, DragDropEffects, MouseButtons
            result = dict(ok=True, cancelled=True)

            def start_drag():
                if not Control.MouseButtons.HasFlag(MouseButtons.Left):
                    return  # The user released before the bridge reached the UI thread.
                import ctypes
                ctypes.windll.user32.ReleaseCapture()
                files = StringCollection()
                files.Add(path)
                data = DataObject()
                data.SetFileDropList(files)
                effect = native.DoDragDrop(data, DragDropEffects.Copy)
                result['cancelled'] = effect == getattr(DragDropEffects, 'None')

            native.Invoke(Action(start_drag))
            return result
        except Exception as error:
            return dict(ok=False, error=str(error))
        finally:
            self._busy.release()
