"""Exercise the actual WAV/FLAC tag rewrite with a simulated ADB filesystem."""
import base64
import hashlib
import json
from pathlib import Path
import shlex
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import phone_titles
from tools.iris_fixture import write_wav


class PhoneTitleTests(unittest.TestCase):
    def test_title_rewrite_is_lossless_and_keeps_exact_filename(self):
        real_run = subprocess.run
        ffmpeg = shutil.which('ffmpeg')
        self.assertTrue(ffmpeg)
        for extension in ('.wav', '.flac'):
            with self.subTest(extension=extension), tempfile.TemporaryDirectory() as work:
                source = write_wav(Path(work) / 'source.wav')
                if extension == '.flac':
                    converted = Path(work) / 'source.flac'
                    real_run([ffmpeg, '-v', 'error', '-i', str(source), str(converted)], check=True)
                    source = converted
                name = "PV_ Why’d You Stop [original-id]" + extension
                path = '/sdcard/Music/Suno/' + name
                files = {path: source.read_bytes()}
                original = files[path]
                refreshes = []

                def transport(cmd, **kwargs):
                    if cmd[0] != '/fake/adb':
                        return real_run(cmd, **kwargs)
                    args = cmd[3:]
                    if args[0] == 'push':
                        files[args[2]] = Path(args[1]).read_bytes()
                        out = b'copied'
                    else:
                        parts = shlex.split(args[1])
                        if parts[0] == 'cat':
                            out = files[parts[1]]
                        elif parts[0] == 'sha256sum':
                            out = (hashlib.sha256(files[parts[1]]).hexdigest() + '  file').encode()
                        elif parts[0] == 'mv':
                            files[parts[-1]] = files.pop(parts[-2])
                            out = b''
                        elif parts[0] == 'rm':
                            files.pop(parts[-1], None)
                            out = b''
                        else:
                            request = json.loads(base64.b64decode(parts[-1]))
                            self.assertEqual(request, {'name': name, 'title': 'Never Said It Was Over'})
                            refreshed = Path(work) / ('phone' + extension)
                            refreshed.write_bytes(files[path])
                            tags = real_run([shutil.which('ffprobe'), '-v', 'error', '-show_entries',
                                             'format_tags=title', '-of', 'json', str(refreshed)], capture_output=True, check=True)
                            self.assertEqual(json.loads(tags.stdout)['format']['tags']['title'], request['title'])
                            refreshes.append(request)
                            out = b'Bundle[{updated=1}]'
                    return subprocess.CompletedProcess(cmd, 0, stdout=out, stderr=b'')

                with patch('phone_titles.subprocess.run', side_effect=transport):
                    phone_titles.update_title('/fake/adb', 'serial', '/sdcard/Music/Suno', name,
                                              'Never Said It Was Over', ffmpeg)
                self.assertEqual(list(files), [path])
                self.assertNotEqual(files[path], original)
                self.assertEqual(len(refreshes), 1)


if __name__ == '__main__':
    unittest.main()
