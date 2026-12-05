"""Local LRCGen bridge. Only selected audio and supplied lyrics leave Iris."""
import json
import os
from pathlib import Path
import subprocess
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid


class LocalAligner:
    url = 'http://127.0.0.1:8000'

    def __init__(self):
        self.start_lock = threading.Lock()

    def request(self, route, data=None, content_type=None, timeout=15):
        req = urllib.request.Request(self.url + route, data=data)
        if content_type:
            req.add_header('Content-Type', content_type)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as response:
                return json.load(response)
        except urllib.error.HTTPError as error:
            raise ValueError('LRCGen could not process this request. Check that it is running correctly.') from error
        except (urllib.error.URLError, TimeoutError, OSError) as error:
            raise ValueError('LRCGen is unavailable. Start LRCGen and try again.') from error

    def available(self):
        try:
            return self.request('/openapi.json', timeout=2).get('info', {}).get('title') == 'LRC Generator'
        except ValueError:
            return False

    def ensure_running(self):
        with self.start_lock:
            if self.available():
                return
            candidates = [Path(os.environ.get('LOCALAPPDATA', '')) / 'LRCGen',
                          Path.home() / 'AppData' / 'Local' / 'LRCGen',
                          Path.home() / 'AppData' / 'Local' / 'Packages' / 'OpenAI.Codex_2p2nqsd0c76g0' / 'LocalCache' / 'Local' / 'LRCGen']
            root = next((p for p in candidates if (p / 'venv' / 'Scripts' / 'python.exe').is_file() and (p / 'app.py').is_file()), None)
            if root is None:
                raise ValueError('LRCGen was not found. Open the installed LRCGen app, then retry alignment.')
            with (root / 'server.log').open('ab') as log:
                process = subprocess.Popen([str(root / 'venv' / 'Scripts' / 'python.exe'), '-m', 'uvicorn',
                                            'app:app', '--host', '127.0.0.1', '--port', '8000'],
                                           cwd=root, stdout=log, stderr=log,
                                           creationflags=0x08000000 if os.name == 'nt' else 0)
            for _ in range(90):
                if self.available():
                    return
                if process.poll() is not None:
                    raise ValueError('LRCGen did not start. Open it from its shortcut and retry.')
                time.sleep(1)
            raise ValueError('LRCGen took too long to start. Open it from its shortcut and retry.')

    def submit(self, clip, lyrics, model, language, isolation):
        boundary = 'iris-' + uuid.uuid4().hex
        body = (f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="iris-clip.wav"\r\n'
                'Content-Type: audio/wav\r\n\r\n').encode() + Path(clip).read_bytes() + f'\r\n--{boundary}--\r\n'.encode()
        uploaded = self.request('/api/upload', body, f'multipart/form-data; boundary={boundary}', timeout=90)
        form = urllib.parse.urlencode(dict(file_id=uploaded['file_id'], lyrics=lyrics, model_name=model,
                                          language=language, vocal_isolation='true' if isolation else 'false',
                                          uvr_model_id='UVR-MDX-NET-Inst_HQ_3')).encode()
        return self.request('/api/transcribe', form, 'application/x-www-form-urlencoded')['job_id']

    def poll(self, job_id):
        return self.request('/api/job/' + job_id)
