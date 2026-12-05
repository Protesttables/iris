"""Comparison-only keys for duplicate metadata; never rewrite stored song text."""
import re
import unicodedata


SECTION = re.compile(r'^(?:(?:pre|post|final)[ -]?)?(?:verse|chorus|hook|intro|outro|bridge|breakdown|instrumental|refrain)\b', re.I)
DIRECTION = re.compile(r'\b(?:vocals?|drums?|bass|snare|hi[ -]?hat|pads?|synths?|percussion|guitar|piano|strings|instrumental|harmonies|falsetto|whisper|echoes|reverb)\b', re.I)


def text_key(value):
    value = unicodedata.normalize('NFKC', value or '').casefold()
    value = value.replace('’', "'").replace('‘', "'")
    return ' '.join(re.findall(r"\w+(?:'\w+)*", value))


def lyric_key(value):
    def unwrap(match):
        content = ' '.join(match.group(1).split())
        # Retain uncertain/ad-lib text such as [No clean exit] or (oh no).
        # A musical word inside a sung phrase is not itself a stage direction.
        sung_phrase = re.match(r'^(?:i|we|you|he|she|they|it|my|your|our)\b', content, re.I)
        direction = SECTION.search(content) or (not sung_phrase and DIRECTION.search(content)) or content.casefold() == 'climactic and raw'
        return ' ' if direction else ' ' + content + ' '
    value = re.sub(r'\[([^\[\]]*)\]', unwrap, value or '')
    value = re.sub(r'\(([^()]*)\)', unwrap, value)
    return text_key(value)


class MetadataConflict:
    def __init__(self):
        self.lyrics = set()
        self.styles = set()

    def step(self, style, lyrics):
        self.lyrics.add(lyric_key(lyrics))
        self.styles.add(text_key(style))

    def finalize(self):
        if len(self.lyrics) > 1:
            return 1
        # Imports may contain a shortened prefix of the full style prompt.
        # Keep both originals; a truncated copy alone is not a contradiction.
        longest = max(self.styles, key=len, default='')
        return int(any(style and style != longest and not longest.startswith(style + ' ') for style in self.styles))


def register_metadata_comparison(connection):
    connection.create_aggregate('metadata_conflict', 2, MetadataConflict)
