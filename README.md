# Iris

Iris is a local Flask studio for managing releases, promo clips, captions, and the posting schedule for AI music projects **Protest V** and **Stillwater Pace**.

It is meant to run on the machine that holds the music library. Live databases, audio masters, clip videos, and song timing files are not in this repository.

## Requirements

- Python 3.10+
- FFmpeg on your PATH, or set `IRIS_FFMPEG` in `.env`

## Setup

```bash
python -m venv .venv
source .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env               # then set your local paths
```

Iris expects a local `library_clean.db` next to the app (and will also use `studio.db` for clips and scheduling). Those files are gitignored and are not published.

## Run

Browser mode:

```bash
python app.py
```

Then open http://localhost:5000

Desktop window (Windows, uses pywebview):

```bash
python iris.py
```

Or double-click `Launch Iris.vbs`.

## Configuration

See `.env.example`. The main variables are:

- `SUNO_AUDIO_LIBRARY_ROOT` — folder of managed audio files
- `SUNO_CLIPS_ROOT` — finished promo clips (keep this outside the song library)
- `IRIS_FFMPEG` — optional full path to ffmpeg

Do not commit `.env`, `*.db`, logs, or media files.
