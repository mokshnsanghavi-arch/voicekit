"""Generates the 1200x630 Open Graph images in public/og/.
Run: python3 scripts/make-og.py "SiteName"   (needs Pillow and DejaVu Sans)
Re-run after renaming the site."""
import sys
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

NAME = sys.argv[1] if len(sys.argv) > 1 else "VoiceKit"
OUT = Path(__file__).resolve().parent.parent / "public" / "og"
OUT.mkdir(parents=True, exist_ok=True)
BG, TEXT, MUTED, ACCENT, SOFT = "#faf7f2", "#231f1a", "#5b5349", "#1d6b5f", "#e1eee8"
FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"

PAGES = {
    "default": ("Voice tools that stay on your device", "Read text aloud and transcribe audio. Free, private, offline."),
    "read-aloud": ("Read Aloud", "Text, PDFs, EPUBs and Word files, read in a natural voice."),
    "transcribe": ("Transcribe", "Audio and video to editable text, including Indian languages."),
}


def wrap(draw, text, font, width):
    words, lines, line = text.split(), [], ""
    for w in words:
        trial = f"{line} {w}".strip()
        if draw.textlength(trial, font=font) <= width:
            line = trial
        else:
            lines.append(line)
            line = w
    lines.append(line)
    return lines


for slug, (title, sub) in PAGES.items():
    img = Image.new("RGB", (1200, 630), BG)
    d = ImageDraw.Draw(img)
    # logo
    d.rounded_rectangle((80, 80, 152, 152), radius=20, fill=ACCENT)
    for x, (y0, y1) in zip((98, 107, 116, 125, 134), ((109, 123), (102, 130), (97, 135), (104, 128), (111, 121))):
        d.line((x, y0, x, y1), fill=BG, width=5)
    d.text((172, 92), NAME, font=ImageFont.truetype(BOLD, 44), fill=TEXT)
    y = 220
    tf = ImageFont.truetype(BOLD, 72 if len(title) < 20 else 60)
    for line in wrap(d, title, tf, 1040):
        d.text((80, y), line, font=tf, fill=TEXT)
        y += tf.size + 14
    sf = ImageFont.truetype(FONT, 34)
    for line in wrap(d, sub, sf, 1040):
        d.text((80, y + 10), line, font=sf, fill=MUTED)
        y += 46
    badge = "Runs on your device. Nothing is uploaded."
    bf = ImageFont.truetype(BOLD, 26)
    bw = d.textlength(badge, font=bf)
    d.rounded_rectangle((80, 520, 80 + bw + 48, 572), radius=26, fill=SOFT)
    d.text((104, 531), badge, font=bf, fill="#134a41")
    img.save(OUT / f"{slug}.png", optimize=True)
    print("wrote", OUT / f"{slug}.png")
