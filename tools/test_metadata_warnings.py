"""Duplicate warning regressions; all API writes go to disposable fixtures."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from tools.iris_fixture import IrisEnv, write_wav


class WarningTests(unittest.TestCase):
    def setUp(self):
        self.env = IrisEnv()
        self.path = write_wav(self.env.library / 'Review Queue' / 'SP - Song.wav')

    def tearDown(self):
        self.env.close()

    def add(self, lyrics, style='Piano and drums', **extra):
        return self.env.add_song('Song', lyrics=lyrics, style_description=style,
                                 audio_file_path=str(self.path), audio_file_name=self.path.name,
                                 audio_file_present=1, **extra)

    def issues(self):
        response = self.env.client.get('/api/review_queue')
        self.assertEqual(response.status_code, 200)
        return response.json['songs'][0]['metadata_issues']

    def test_archived_and_missing_file_records_do_not_create_conflicts(self):
        self.add('The actual words')
        self.add('Different archived lyrics', is_archived=1)
        self.env.add_song('Missing record', lyrics='Other lyrics', style_description='Other style',
                          audio_file_path=str(self.path), audio_file_present=0)
        self.assertEqual(self.issues(), [])

    def test_wrapping_labels_and_directions_do_not_create_conflicts(self):
        self.add('[Verse 1]\n[old work-song feel, percussion]\nSecrets have a\n\nway of tearing apart\n[No clean exit]\n[Final Chorus]\n[Climactic and Raw]')
        self.add('[Verse 1: old work-\n\nsong feel, percussion]\nSecrets have a way of tearing apart\n(No clean exit)\n[Final Chorus - Climactic\n\nand Raw]')
        # Include the real split-tag pattern, without treating unknown ad-libs as directions.
        self.assertEqual(self.issues(), [])

    def test_prefix_style_and_directive_wrapping_are_not_conflicts(self):
        self.add('[Verse 1]\n[bass and light drums only]\nNight still hummin\n[bare vocal]\nDark kiss sun', style='Warm baritone, soft drums')
        self.add('[Verse 1 - bass and light drums only]\nNight still hummin\n(bare vocal)\nDark kiss sun', style='Warm baritone, soft drums. Wide stereo and airy pads')
        self.assertEqual(self.issues(), [])

    def test_real_lyric_changes_still_warn_and_are_not_modified(self):
        self.add('[Chorus]\nI let it ring\nI do not reply')
        self.add('[Hook]\nRing ring let it ring\nI paid for this calm')
        before = self.env.db.execute('SELECT id,lyrics,style_description FROM songs ORDER BY id').fetchall()
        self.assertEqual(self.issues(), ['Conflicting duplicate metadata'])
        after = self.env.db.execute('SELECT id,lyrics,style_description FROM songs ORDER BY id').fetchall()
        self.assertEqual(before, after)

    def test_different_style_and_sung_adlibs_still_warn(self):
        self.add('Same words\n(oh no)', style='Piano')
        self.add('Same words\n(oh yes)', style='Heavy metal guitars')
        self.assertEqual(self.issues(), ['Conflicting duplicate metadata'])

    def test_same_lyrics_with_incompatible_styles_still_warn(self):
        self.add('Same words', style='Piano ballad')
        self.add('Same words', style='Heavy metal guitars')
        self.assertEqual(self.issues(), ['Conflicting duplicate metadata'])

    def test_musical_words_in_sung_phrases_are_not_discarded(self):
        self.add('Same words\n(I hear drums)')
        self.add('Same words\n(I hear bass)')
        self.assertEqual(self.issues(), ['Conflicting duplicate metadata'])

    def test_missing_lyrics_remains_a_separate_issue(self):
        self.add('')
        self.assertEqual(self.issues(), ['Missing lyrics'])


if __name__ == '__main__':
    unittest.main()
