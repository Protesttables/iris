"""Targeted, lossless phone title updates. Existing paths keep favorites attached."""
import base64
import hashlib
import json
from pathlib import Path
import posixpath
import shlex
import subprocess
import tempfile
import uuid


def update_title(adb, serial, root, name, title, ffmpeg):
    if posixpath.basename(name) != name or name in ('', '.', '..'):
        raise ValueError('Invalid phone filename')
    if Path(name).suffix.lower() not in ('.wav', '.flac'):
        raise ValueError('Automatic title updates support WAV and FLAC files')
    remote = posixpath.join(root, name)
    temporary = posixpath.join(root, '.iris-title-' + uuid.uuid4().hex + '.tmp')
    flags = getattr(subprocess, 'CREATE_NO_WINDOW', 0)

    def run(args):
        result = subprocess.run(args, capture_output=True, timeout=180, creationflags=flags)
        if result.returncode:
            raise RuntimeError(result.stderr.decode('utf-8', 'replace')[-300:] or 'Phone title update failed')
        return result.stdout

    def phone(*args):
        return run([adb, '-s', serial, *args])

    def digest(path):
        return run([ffmpeg, '-v', 'error', '-i', str(path), '-map', '0:a:0', '-c:a', 'pcm_s32le',
                    '-f', 'hash', '-hash', 'sha256', 'pipe:1'])

    with tempfile.TemporaryDirectory(prefix='iris-title-') as work:
        original = Path(work) / ('original' + Path(name).suffix)
        updated = Path(work) / ('updated' + Path(name).suffix)
        original.write_bytes(phone('exec-out', 'cat ' + shlex.quote(remote)))
        run([ffmpeg, '-v', 'error', '-y', '-i', str(original), '-map', '0', '-c', 'copy',
             '-map_metadata', '0', '-metadata', 'title=' + title, str(updated)])
        if digest(original) != digest(updated):
            raise RuntimeError('Audio verification failed; original phone file unchanged')
        # Android cannot read WAV INFO titles reliably, so verify the tag here.
        ffprobe = str(Path(ffmpeg).with_name('ffprobe' + Path(ffmpeg).suffix))
        tags = json.loads(run([ffprobe, '-v', 'error', '-show_entries', 'format_tags=title',
                               '-of', 'json', str(updated)]))
        if tags.get('format', {}).get('tags', {}).get('title') != title:
            raise RuntimeError('Title tag verification failed; original phone file unchanged')
        expected = hashlib.sha256(updated.read_bytes()).hexdigest()
        try:
            phone('push', str(updated), temporary)
            actual = phone('shell', 'sha256sum ' + shlex.quote(temporary)).decode().split()[0]
            if expected != actual:
                raise RuntimeError('Transfer verification failed; original phone file unchanged')
            phone('shell', 'mv -f -- ' + shlex.quote(temporary) + ' ' + shlex.quote(remote))
            if phone('shell', 'sha256sum ' + shlex.quote(remote)).decode().split()[0] != expected:
                # Retain a recoverable original on the phone if final verification fails.
                phone('push', str(original), temporary)
                phone('shell', 'mv -f -- ' + shlex.quote(temporary) + ' ' + shlex.quote(remote))
                raise RuntimeError('Installed file verification failed; original restored')
        finally:
            phone('shell', 'rm -f -- ' + shlex.quote(temporary))
        encoded = base64.b64encode(json.dumps({'name': name, 'title': title}).encode()).decode()
        output = phone('shell', 'content call --uri content://com.prote.localmusic.sync '
                       '--method refresh_title --arg ' + shlex.quote(encoded)).decode('utf-8', 'replace')
        if 'updated=1' not in output:
            raise RuntimeError('File updated, but phone library refresh failed; queued for retry: ' + output[-200:])
