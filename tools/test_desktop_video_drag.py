"""Exercise real Windows file-drop data without moving the mouse or uploading."""
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import webview.platforms.winforms  # Load the same native assemblies as Iris.
from System.Windows.Forms import DataObject, DragDropEffects, MouseButtons
from desktop_video_drag import DesktopVideoDragApi


class DragTests(unittest.TestCase):
    def test_audio_drop_resolves_song_id_and_is_copy_only(self):
        calls=[]
        def resolve(song_id):
            self.assertEqual(song_id,42)
            return r'C:\fixture\song.wav'
        native=SimpleNamespace(Invoke=lambda action:action(),DoDragDrop=lambda data,effects:
            (calls.append((list(data.GetFileDropList()),effects)) or DragDropEffects.Copy))
        api=DesktopVideoDragApi(lambda *args:self.fail('must resolve audio'),resolve)
        api._window=SimpleNamespace(native=native)
        forms=SimpleNamespace(Control=SimpleNamespace(MouseButtons=SimpleNamespace(HasFlag=lambda flag:True)),
                              DataObject=DataObject,DragDropEffects=DragDropEffects,MouseButtons=MouseButtons)
        with patch.dict(sys.modules,{'System.Windows.Forms':forms}), patch('ctypes.windll.user32.ReleaseCapture'):
            self.assertEqual(api.drag_audio('42'),dict(ok=True,cancelled=False))
        self.assertEqual(calls,[([r'C:\fixture\song.wav'],DragDropEffects.Copy)])

    def test_missing_audio_returns_error(self):
        def missing(song_id):raise LookupError('Audio missing')
        api=DesktopVideoDragApi(lambda *args:None,missing)
        api._window=SimpleNamespace(native=None)
        self.assertEqual(api.drag_audio(42),dict(ok=False,error='Audio missing'))
        self.assertFalse(api._busy.locked())

    def test_file_drop_is_copy_only_and_uses_resolved_video(self):
        calls=[]
        def drop(data,effects):
            calls.append((list(data.GetFileDropList()),effects))
            return DragDropEffects.Copy
        native=SimpleNamespace(Invoke=lambda action:action(),DoDragDrop=drop)
        api=DesktopVideoDragApi(lambda pid,vid,name:r'C:\fixture\selected.mp4')
        api._window=SimpleNamespace(native=native)
        forms=SimpleNamespace(Control=SimpleNamespace(MouseButtons=SimpleNamespace(HasFlag=lambda flag:True)),
                              DataObject=DataObject,DragDropEffects=DragDropEffects,MouseButtons=MouseButtons)
        with patch.dict(sys.modules,{'System.Windows.Forms':forms}), patch('ctypes.windll.user32.ReleaseCapture'):
            result=api.drag_video(1,12,'ignored.mp4')
        self.assertEqual(result,dict(ok=True,cancelled=False))
        self.assertEqual(calls,[([r'C:\fixture\selected.mp4'],DragDropEffects.Copy)])

    def test_released_mouse_cancels_without_starting_drag(self):
        api=DesktopVideoDragApi(lambda *args:r'C:\fixture\selected.mp4')
        native=SimpleNamespace(Invoke=lambda action:action(),DoDragDrop=lambda *args:self.fail('released mouse must not drag'))
        api._window=SimpleNamespace(native=native)
        forms=SimpleNamespace(Control=SimpleNamespace(MouseButtons=SimpleNamespace(HasFlag=lambda flag:False)),
                              DataObject=DataObject,DragDropEffects=DragDropEffects,MouseButtons=MouseButtons)
        with patch.dict(sys.modules,{'System.Windows.Forms':forms}):
            self.assertEqual(api.drag_video(1,12),dict(ok=True,cancelled=True))

    def test_missing_video_returns_error_and_releases_drag_lock(self):
        def missing(*args):raise LookupError('Video missing')
        api=DesktopVideoDragApi(missing)
        api._window=SimpleNamespace(native=None)
        self.assertEqual(api.drag_video(1,12),dict(ok=False,error='Video missing'))
        self.assertFalse(api._busy.locked())


if __name__=='__main__':unittest.main()
