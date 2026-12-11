"""Builds the small sample documents used by the end-to-end tests
(tests/fixtures/docs/). Run: python3 scripts/make-sample-docs.py
Needs reportlab and python-docx (pip install reportlab python-docx)."""
import zipfile
from pathlib import Path

from docx import Document
from reportlab.lib.pagesizes import letter
from reportlab.pdfgen import canvas

OUT = Path(__file__).resolve().parent.parent / "tests" / "fixtures" / "docs"
OUT.mkdir(parents=True, exist_ok=True)


def pdf():
    """Three pages with a running header, page numbers, a hyphenated word and a paragraph split across pages."""
    c = canvas.Canvas(str(OUT / "sample.pdf"), pagesize=letter)
    w, h = letter
    pages = [
        ["The lighthouse keeper climbed the stairs every evening at", "dusk. He lit the great lamp and watched the ships pass in", "the dark, counting them one by one.", "", "On stormy nights the work was hard and the hours were long-", "er than usual, but he never once missed his watch, and the"],
        ["ships never once ran aground on the rocks below the tower.", "", "In the morning he wrote everything down in a small book."],
        ["Years later the book was found in a drawer.", "", "It was full of ships, weather, and quiet days."],
    ]
    for n, lines in enumerate(pages, start=1):
        c.setFont("Helvetica", 9)
        c.drawString(72, h - 40, "The Keeper's Log - A Short Story")
        c.drawCentredString(w / 2, 40, str(n))
        c.setFont("Helvetica", 12)
        y = h - 100
        for line in lines:
            if line:
                c.drawString(72, y, line)
            y -= 16 if line else 26
        c.showPage()
    c.save()


def docx():
    d = Document()
    d.add_heading("Field Notes", level=1)
    d.add_paragraph("The river was high this spring. We counted forty herons along the bank.")
    d.add_heading("Weather", level=2)
    d.add_paragraph("Rain fell for six days. The path to the old mill flooded twice.")
    d.add_heading("Second Visit", level=1)
    d.add_paragraph("By June the water had dropped and the herons had moved upstream.")
    d.save(OUT / "sample.docx")


def epub():
    """A minimal EPUB 3 with a nav document and two chapters (plus a cover with no text)."""
    files = {
        "mimetype": "application/epub+zip",
        "META-INF/container.xml": '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
        "OEBPS/content.opf": '<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">sample-book</dc:identifier><dc:title>The Small Garden</dc:title><dc:language>en</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/><item id="c1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="cover"/><itemref idref="c1"/><itemref idref="c2"/></spine></package>',
        "OEBPS/nav.xhtml": '<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol><li><a href="text/ch1.xhtml">Seeds</a></li><li><a href="text/ch2.xhtml#start">Rain</a></li></ol></nav></body></html>',
        "OEBPS/cover.xhtml": '<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Cover</title></head><body><img src="cover.jpg" alt=""/></body></html>',
        "OEBPS/text/ch1.xhtml": '<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Seeds</title><script>window.evil = 1</script></head><body><h1>Seeds</h1><p>Mira planted the seeds in rows.</p><p>She watered them every morning<sup><a epub:type="noteref" href="#n1">1</a></sup>.</p><aside epub:type="footnote" id="n1"><p>With rainwater from the barrel.</p></aside></body></html>',
        "OEBPS/text/ch2.xhtml": '<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Rain</title></head><body><h1 id="start">Rain</h1><p>Then the rain came, and the garden grew.</p><ul><li>Beans</li><li>Peas</li></ul></body></html>',
    }
    with zipfile.ZipFile(OUT / "sample.epub", "w") as z:
        z.writestr(zipfile.ZipInfo("mimetype"), files.pop("mimetype"), compress_type=zipfile.ZIP_STORED)
        for name, content in files.items():
            z.writestr(name, content, compress_type=zipfile.ZIP_DEFLATED)


def text_files():
    (OUT / "sample.txt").write_text(
        "This plain text file was wrapped at a fixed\nwidth, so its lines break in the middle of\nsentences.\n\nA second paragraph follows here.\n"
    )
    (OUT / "sample.md").write_text("# Notes\n\nSome **bold** text and a [link](https://example.com).\n\n- first item\n- second item\n")


if __name__ == "__main__":
    pdf()
    docx()
    epub()
    text_files()
    print("wrote", sorted(p.name for p in OUT.iterdir()))
