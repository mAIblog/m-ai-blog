"""Prints the code points of the Noto Sans JP subset used for OGP images, one hex value per line.

Base: ASCII / Latin-1 / general punctuation and symbols, kana, CJK symbols, full/half-width
forms, every character of JIS X 0208 (level 1 and 2 kanji) plus the NEC/IBM extensions (cp932),
and the Joyo kanji that JIS X 0208 lacks. --wide also adds JIS X 0213 (level 3 and 4 kanji).

Runs on the standard library only: python3 -I scripts/charset.py [--wide]
"""

import sys

RANGES = [
    (0x0020, 0x007E),  # ASCII
    (0x00A0, 0x00FF),  # Latin-1 supplement
    (0x0100, 0x017F),  # Latin extended-A
    (0x0391, 0x03C9),  # Greek
    (0x0401, 0x0451),  # Cyrillic (JIS X 0208 row 7)
    (0x2010, 0x206F),  # general punctuation (dashes, quotes, ellipsis, word joiner)
    (0x2100, 0x218F),  # letterlike symbols, number forms
    (0x2190, 0x21FF),  # arrows
    (0x2200, 0x22FF),  # math operators
    (0x2460, 0x24FF),  # enclosed alphanumerics
    (0x2500, 0x257F),  # box drawing
    (0x25A0, 0x25FF),  # geometric shapes
    (0x2600, 0x26FF),  # misc symbols (text presentation)
    (0x3000, 0x303F),  # CJK symbols and punctuation
    (0x3040, 0x309F),  # hiragana
    (0x30A0, 0x30FF),  # katakana
    (0x31F0, 0x31FF),  # katakana phonetic extensions
    (0x3200, 0x32FF),  # enclosed CJK
    (0x3300, 0x33FF),  # CJK compatibility (squared units)
    (0xFF00, 0xFFEF),  # half-width and full-width forms
]

# Joyo kanji (2010) outside JIS X 0208.
JOYO_EXTRA = [0x20B9F, 0x525D, 0x5861, 0x9830]


def two_byte(codec, lead_ranges):
    chars = set()
    for lead in lead_ranges:
        for trail in range(0x40, 0xFD):
            try:
                text = bytes([lead, trail]).decode(codec)
            except UnicodeDecodeError:
                continue
            chars.update(ord(c) for c in text)
    return chars


def main():
    wide = "--wide" in sys.argv[1:]
    points = set()
    for start, end in RANGES:
        points.update(range(start, end + 1))
    sjis_leads = list(range(0x81, 0xA0)) + list(range(0xE0, 0xFD))
    points |= two_byte("cp932", sjis_leads)
    points.update(JOYO_EXTRA)
    if wide:
        points |= two_byte("shift_jis_2004", sjis_leads)
    for p in sorted(points):
        if p >= 0x20 and not 0xD800 <= p <= 0xDFFF:
            print(f"{p:04X}")


if __name__ == "__main__":
    main()
