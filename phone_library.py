"""Ask the companion app to refresh its catalog after a completed USB sync."""
import re


def refresh_library(payload, serial, run_adb):
    supported = bool(payload.get('library_refresh'))
    result = {'library_refresh_supported': supported, 'library_refreshed': False,
              'library_refresh_errors': []}
    if not supported:
        return result
    try:
        code, out, err = run_adb(['-s', serial, 'shell',
            'content call --uri content://com.prote.localmusic.sync --method refresh_library'], timeout=180)
        count = re.search(r'\btracks=(\d+)', out or '')
        if code or 'error=' in (out or '') or not re.search(r'\brefreshed=true\b', out or '') or not count:
            raise RuntimeError((err or out or 'Phone did not confirm its library refresh').strip()[-250:])
        result.update(library_refreshed=True, library_tracks=int(count[1]))
        volume = re.search(r'\bvolume_status=(\w+)', out or '')
        pending = re.search(r'\bvolume_pending=(\d+)', out or '')
        if volume:
            result.update(volume_check_status=volume[1], volume_check_pending=int(pending[1]) if pending else 0)
    except Exception as exc:
        result['library_refresh_errors'].append({'title': 'Phone library refresh', 'error': str(exc)})
    return result
