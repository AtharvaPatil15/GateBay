"""Builds the Zephyr CSV, spreadsheet, Markdown and traceability files from source/*.txt."""
import csv
import re
import sys
import zipfile
from collections import Counter
from pathlib import Path
from xml.sax.saxutils import escape

HERE = Path(__file__).resolve().parent
CASE = re.compile(r"^\[([A-Z0-9]+-\d{3})\] (High|Normal|Low) \| ([^|]*) \| ([^|]*) \| (.+)$")


def parse():
    cases, folder, component = [], "", ""
    for path in sorted((HERE / "source").glob("*.txt")):
        for n, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
            where = f"{path.name}:{n}"
            if not line.strip():
                continue
            if line.startswith("== "):
                folder, component = (x.strip() for x in line[3:].split(" | "))
            elif line.startswith("["):
                m = CASE.match(line)
                if not m:
                    sys.exit(f"{where}: bad case header")
                key, priority, labels, req, name = (x.strip() for x in m.groups())
                cases.append(dict(key=key, priority=priority, labels=labels.split(","), req=req, name=name,
                                  folder=folder, component=component, objective="", precondition="", steps=[]))
            elif line.startswith("obj: "):
                cases[-1]["objective"] = line[5:]
            elif line.startswith("pre: "):
                cases[-1]["precondition"] = line[5:]
            elif line.startswith("- "):
                parts = line[2:].split(" :: ")
                if len(parts) != 3:
                    sys.exit(f"{where}: a step needs action :: data :: expected")
                cases[-1]["steps"].append(parts)
            else:
                sys.exit(f"{where}: unreadable line")
    dup = [k for k, c in Counter(c["key"] for c in cases).items() if c > 1]
    empty = [c["key"] for c in cases if not (c["steps"] and c["objective"] and c["precondition"])]
    if dup or empty:
        sys.exit(f"duplicate ids {dup}, incomplete cases {empty}")
    known = {c["key"] for c in cases}
    for doc in ("test-scenarios.md", "README.md"):
        refs = set(re.findall(r"\b[A-Z0-9]{3,4}-\d{3}\b", (HERE / doc).read_text(encoding="utf-8")))
        if refs - known:
            sys.exit(f"{doc} refers to unknown cases: {sorted(refs - known)}")
    return cases


STATUS = "Draft"  # nothing here has been reviewed or run yet


HEAD = ["Name", "Status", "Precondition", "Objective", "Folder", "Priority", "Component", "Labels", "Coverage",
        "Test Script (Step-by-Step) - Step", "Test Script (Step-by-Step) - Test Data",
        "Test Script (Step-by-Step) - Expected Result"]


def write_csv(cases):
    with open(HERE / "GateBay-zephyr-import.csv", "w", newline="", encoding="utf-8-sig") as f:
        w = csv.writer(f)
        w.writerow(HEAD)
        for c in cases:
            for i, step in enumerate(c["steps"]):
                head = [f"{c['key']} {c['name']}", STATUS, c["precondition"], c["objective"], c["folder"],
                        c["priority"], c["component"], " ".join(c["labels"]), c["req"]] if i == 0 else [""] * 9
                w.writerow(head + step)


def sheet_xml(rows, widths):
    def col(i):
        return (col(i // 26 - 1) if i >= 26 else "") + chr(65 + i % 26)

    cols = "".join(f'<col min="{i}" max="{i}" width="{w}" customWidth="1"/>' for i, w in enumerate(widths, 1))
    body = []
    for r, row in enumerate(rows, 1):
        cells = "".join(
            f'<c r="{col(i)}{r}" t="inlineStr" s="{1 if r == 1 else 2}"><is><t xml:space="preserve">'
            f"{escape(str(v))}</t></is></c>" for i, v in enumerate(row))
        body.append(f'<row r="{r}">{cells}</row>')
    return ('<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
            '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" state="frozen"/></sheetView></sheetViews>'
            f'<cols>{cols}</cols><sheetData>{"".join(body)}</sheetData>'
            f'<autoFilter ref="A1:{col(len(widths) - 1)}{len(rows)}"/></worksheet>')


def write_xlsx(cases):
    rows = [["Id", "Folder", "Title", "Priority", "Labels", "Requirement", "Precondition", "Step", "Action",
             "Test data", "Expected result", "Actual result", "Status", "Tester", "Date", "Defect"]]
    for c in cases:
        for i, (a, d, e) in enumerate(c["steps"], 1):
            rows.append([c["key"], c["folder"], c["name"], c["priority"], ", ".join(c["labels"]), c["req"],
                         c["precondition"] if i == 1 else "", str(i), a, d, e, "", "Not Run", "", "", ""])
    widths = [11, 30, 40, 9, 20, 14, 36, 6, 44, 24, 56, 24, 10, 10, 10, 10]
    ns = "http://schemas.openxmlformats.org"
    files = {
        "[Content_Types].xml": f'<Types xmlns="{ns}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
        "_rels/.rels": f'<Relationships xmlns="{ns}/package/2006/relationships"><Relationship Id="rId1" Type="{ns}/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
        "xl/workbook.xml": f'<workbook xmlns="{ns}/spreadsheetml/2006/main" xmlns:r="{ns}/officeDocument/2006/relationships"><sheets><sheet name="Test cases" sheetId="1" r:id="rId1"/></sheets></workbook>',
        "xl/_rels/workbook.xml.rels": f'<Relationships xmlns="{ns}/package/2006/relationships"><Relationship Id="rId1" Type="{ns}/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="{ns}/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
        "xl/styles.xml": f'<styleSheet xmlns="{ns}/spreadsheetml/2006/main"><fonts count="2"><font><sz val="10"/><name val="Calibri"/></font><font><b/><sz val="10"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="3"><xf/><xf fontId="1" applyFont="1"/><xf applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf></cellXfs></styleSheet>',
        "xl/worksheets/sheet1.xml": sheet_xml(rows, widths),
    }
    with zipfile.ZipFile(HERE / "GateBay-test-cases.xlsx", "w", zipfile.ZIP_DEFLATED) as z:
        for name, data in files.items():
            z.writestr(name, data)


def cell(s):
    # Angle brackets and pipes would otherwise be read as HTML or a column break.
    return s.replace("|", "\\|").replace("<", "&lt;").replace(">", "&gt;")


def write_md(cases):
    out = ["# GateBay detailed test cases", ""]
    folder = None
    for c in cases:
        if c["folder"] != folder:
            folder = c["folder"]
            out += [f"## {folder.removeprefix('/GateBay/')}", ""]
        out += [f"### {c['key']} {cell(c['name'])}", "",
                f"**Priority:** {c['priority']} · **Requirement:** {c['req']} · **Labels:** {', '.join(c['labels'])} · **Status:** {STATUS}", "",
                f"**Objective:** {cell(c['objective'])}", "", f"**Precondition:** {cell(c['precondition'])}", "",
                "| # | Step | Test data | Expected result |", "|---|------|-----------|-----------------|"]
        out += [f"| {i} | {cell(a)} | {cell(d)} | {cell(e)} |" for i, (a, d, e) in enumerate(c["steps"], 1)]
        out.append("")
    (HERE / "GateBay-test-cases.md").write_text("\n".join(out), encoding="utf-8", newline="\n")


def write_trace(cases):
    req = {}
    for c in cases:
        for r in c["req"].split(","):
            req.setdefault(r.strip(), []).append(c["key"])
    order = lambda r: [int(x) if x.isdigit() else x for x in re.split(r"(\d+)", r)]
    by_folder = Counter(c["folder"].split("/")[2] for c in cases)
    out = ["# Traceability and counts", "",
           f"{len(cases)} cases, {sum(len(c['steps']) for c in cases)} steps. "
           f"High {sum(c['priority'] == 'High' for c in cases)}, Normal {sum(c['priority'] == 'Normal' for c in cases)}, "
           f"Low {sum(c['priority'] == 'Low' for c in cases)}. "
           f"Smoke {sum('smoke' in c['labels'] for c in cases)}. Planned {sum('planned' in c['labels'] for c in cases)}.", "",
           "| Area | Cases |", "|------|-------|"]
    out += [f"| {k} | {v} |" for k, v in sorted(by_folder.items())]
    out += ["", "| Requirement | Cases |", "|-------------|-------|"]
    out += [f"| {r} | {', '.join(req[r])} |" for r in sorted(req, key=order) if r != "-"]
    wanted = ([f"FR-{i}" for i in range(1, 33)] + ["FR-1a", "FR-1b", "FR-10a"]
              + [f"DEMO-{i}" for i in range(1, 10)] + [f"NFR-{i}" for i in range(1, 9)])
    missing = [r for r in wanted if r not in req]
    out += ["", f"Requirements with no case: {', '.join(missing) if missing else 'none'}.", ""]
    (HERE / "traceability.md").write_text("\n".join(out), encoding="utf-8", newline="\n")
    print(out[2])
    print("missing:", missing)


if __name__ == "__main__":
    all_cases = parse()
    write_csv(all_cases)
    write_xlsx(all_cases)
    write_md(all_cases)
    write_trace(all_cases)
