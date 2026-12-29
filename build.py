"""Builds the dashboard: reads projects/*/plan and projects/*/data, writes _site/.

  py build.py            build once
  py build.py --serve    build, then preview on http://localhost:8795
"""
import calendar, csv, datetime as dt, io, json, os, re, shutil, sys, warnings, zipfile
from collections import defaultdict
from pathlib import Path

import openpyxl

warnings.filterwarnings("ignore", category=UserWarning, module="openpyxl")
ROOT = Path(__file__).resolve().parent
OUT = ROOT / "_site"
ROW_CAP = 1000  # Search Console exports stop at 1,000 rows, so every month is cut to the same size.


def txt(v):
    return "" if v is None else str(v).strip()


def slug(s):
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")


def cap(s):
    return s[:1].upper() + s[1:]


def rows_of(ws):
    return [list(r) for r in ws.iter_rows(values_only=True)]


# ---------------------------------------------------------------- plans

def plan_files(folder):
    files = [p for p in sorted((folder / "plan").glob("*.xlsx")) if not p.name.startswith("~$")]
    blog = [p for p in files if "blog" in p.name.lower()]
    pages = [p for p in files if "page-update" in p.name.lower()]
    main = [p for p in files if p not in blog and p not in pages]
    if len(main) != 1:
        raise SystemExit(f"{folder.name}/plan needs exactly one plan workbook, found {len(main)}: {[p.name for p in main]}")
    if len(blog) > 1:
        raise SystemExit(f"{folder.name}/plan has more than one blog plan: {[p.name for p in blog]}")
    if len(pages) > 1:
        raise SystemExit(f"{folder.name}/plan has more than one page update plan: {[p.name for p in pages]}")
    return main[0], (blog[0] if blog else None), (pages[0] if pages else None)


def monday(cfg, week):
    return dt.date.fromisoformat(cfg["start_date"]) + dt.timedelta(days=7 * (week - 1))


def owner(text, cfg):
    text = txt(text)
    if not text or "ask me" in text.lower():
        return ""
    return re.sub(r"\byou\b", cfg["me"], text)


def read_ipg(path, cfg):
    wb = openpyxl.load_workbook(path, data_only=True)
    pid = cfg["id"]
    weeks, tasks = {}, {}
    rows = rows_of(wb["Step by step"])
    col = {txt(h): i for i, h in enumerate(rows[0])}
    for r in rows[1:]:
        g = lambda name: txt(r[col[name]])
        if not g("Week"):
            continue
        w = int(float(g("Week")))
        if not g("Task"):
            title = g("Task title")
            weeks[w] = {"n": w, "start": monday(cfg, w).isoformat(), "title": cap(title.split(": ", 1)[-1]), "why": g("What to do")}
            continue
        tid = f"{pid}-w{w}-t{int(float(g('Task')))}"
        t = tasks.get(tid)
        if not t:
            t = tasks[tid] = {"id": tid, "kind": "task", "title": g("Task title"), "from": w, "to": w, "mode": g("Mode"),
                              "owner": owner(g("Owner"), cfg), "time": g("Time"), "done_when": cap(g("Done when")),
                              "status": g("Status") or "To do", "steps": []}
        t["steps"].append(g("What to do"))
    setup, on = [], False
    for r in rows_of(wb["Start here"]):
        a, b = r[0], txt(r[1])
        if b.startswith("Before week 1"):
            on = True
            continue
        if on and isinstance(a, (int, float)) and b:
            head, _, rest = b.partition(": ")
            setup.append({"id": f"{pid}-setup-{int(a)}", "kind": "setup", "title": head, "detail": cap(rest), "from": 0, "to": 0,
                          "mode": "Setup", "owner": cfg["me"], "time": "", "done_when": "", "status": txt(r[2]) or "To do", "steps": []})

    library = []

    def blocks(sheet, group, kind):
        cur = None
        for r in rows_of(wb[sheet])[1:]:
            a, b, c = (txt(x) for x in (r + [None] * 3)[:3])
            if a:
                cur = {"id": slug(a), "group": group, "kind": "copy", "label": a, "when": b, "lines": []}
                if kind == "email":
                    cur["meta"] = c
                else:
                    cur["lines"].append(c)
                library.append(cur)
            elif cur is not None:
                cur["lines"].append("" if r[2] is None else str(r[2]).rstrip())
        for it in library:
            while it.get("lines") and not it["lines"][-1]:
                it["lines"].pop()

    blocks("Developer briefs", "Developer briefs", "brief")
    blocks("Emails", "Emails", "email")
    for it in library:
        first = next((l for l in it["lines"] if l), "")
        it["title"] = re.sub(r"^(Subject|Onderwerp):\s*", "", first)

    r = rows_of(wb["Revisie owner map"])
    library.append({"id": "owner-map", "group": "Page rules", "kind": "table", "label": "Owner map", "title": txt(r[0][0]),
                    "intro": txt(r[1][0]), "head": [txt(x) for x in r[2][:3]], "rows": [[txt(x) for x in q[:3]] for q in r[3:] if txt(q[0])]})
    r = rows_of(wb["Page templates"])
    table = {"id": "title-formulas", "group": "Page rules", "kind": "table", "label": "Titles", "title": "Title and description formulas",
             "intro": "", "head": [txt(x) for x in r[1][:3]], "rows": [], "rules": []}
    library.append(table)
    cur = None
    for q in r[2:]:
        a, b, c = (txt(x) for x in q[:3])
        if a == "Rule":
            table["rules"].append(b)
        elif b.startswith("Order on the page"):
            cur = {"id": "template-" + slug(a.split(" (")[0]), "group": "Page templates", "kind": "list", "label": "Template", "title": a, "items": []}
            library.append(cur)
        elif cur is None and a:
            table["rows"].append([a, b, c])
        elif cur is not None and b:
            cur["items"].append(b)
    cur = None
    for q in rows_of(wb["Procedures"]):
        a, b = txt(q[0]), txt(q[1])
        m = re.match(r"Procedure (\d+) · (.+)", b)
        if m:
            cur = {"id": f"procedure-{m[1]}", "group": "How-to", "kind": "list", "label": f"Procedure {m[1]}", "title": cap(m[2]), "items": []}
            library.append(cur)
        elif cur is not None and a and b:
            cur["items"].append(b)

    kpis = []
    r = rows_of(wb["KPI targets"])
    start = dt.date.fromisoformat(cfg["start_date"])
    periods = []
    for i, h in enumerate(r[1][2:], 2):
        h = txt(h)
        if h.startswith("End "):
            mon = list(calendar.month_abbr).index(h[4:7])
            periods.append((i, h, f"{start.year}-{mon:02d}"))
        elif h:
            periods.append((i, h, f"{start.year}-{start.month + 2:02d}"))
    for q in r[2:]:
        if txt(q[0]) and txt(q[1]):
            kpis.append({"id": slug(txt(q[0])), "label": txt(q[0]), "baseline": txt(q[1]),
                         "targets": [{"name": n, "month": m, "text": txt(q[i])} for i, n, m in periods]})
    return {"weeks": [weeks[k] for k in sorted(weeks)], "tasks": setup + list(tasks.values()), "library": library,
            "kpis": kpis, "questions": [], "phases": cfg["phases"]}


def split_actions(text):
    """One deliverable cell holds one or more actions; make each one a step."""
    text = re.sub(r"\.\s+(?=[A-Z])", ".\n", text)
    text = re.sub(r";\s+", "\n", text)
    return [cap(p.strip().rstrip(".")) + "." for p in text.split("\n") if p.strip()]


def read_money_map(path, cfg):
    wb = openpyxl.load_workbook(path, data_only=True)
    pid = cfg["id"]
    tasks, phases, proof = [], [], ""
    rows = [[txt(x) for x in r[1:8]] for r in rows_of(wb["90-Day Plan"])]
    for r in rows:
        m = re.match(r"Wk (\d+)(?:-(\d+))?$", r[1])
        if m:
            a, b = int(m[1]), int(m[2] or m[1])
            days, _, name = r[0].partition(" — ")
            if not phases or phases[-1]["name"] != name:
                phases.append({"name": name, "days": days, "from": a, "to": b})
            phases[-1]["to"] = b
            tasks.append({"id": f"{pid}-t{len(tasks) + 1}", "kind": "task", "title": r[2], "from": a, "to": b, "mode": "",
                          "owner": owner(r[4], cfg), "time": "", "done_when": "", "lever": r[5], "tag": r[6],
                          "status": "To do", "steps": split_actions(r[3])})
        elif r[0].startswith("Day-90 proof point"):
            proof = r[0]
    # Phases overlap by a week in the plan (Wk 3-4, then Wk 5-6), so a week belongs to the first phase that holds it.
    last = max(t["to"] for t in tasks)
    weeks = []
    for w in range(1, last + 1):
        ph = next((p for p in phases if p["from"] <= w <= p["to"]), phases[-1])
        names = [t["title"] for t in tasks if t["from"] <= w <= t["to"]]
        weeks.append({"n": w, "start": monday(cfg, w).isoformat(), "title": " and ".join([names[0]] + [n[:1].lower() + n[1:] for n in names[1:]]) if names else ph["name"],
                      "why": f"{ph['name']} phase, {ph['days'].lower()}."})

    library = []
    for ws in wb.worksheets:
        if ws.title in ("Start Here", "90-Day Plan", "Open Questions", "Revenue Impact"):
            continue
        r = [[txt(x) for x in q[1:4]] for q in rows_of(ws)]
        h = next((i for i, q in enumerate(r) if q[2] == "Tag"), None)
        first = [txt(q[0]) for q in rows_of(ws)[:2]]
        item = {"id": slug(ws.title), "group": "Strategy", "kind": "cards", "label": ws.title, "title": first[1] or ws.title, "cards": [], "notes": []}
        for i, q in enumerate(r):
            if i <= (h or 0):
                if i > 2 and q[0] and q[1] and i != h:
                    item["notes"].append(f"{q[0]}: {q[1]}")
                continue
            if q[0] and q[1]:
                item["cards"].append({"title": q[0], "text": q[1], "tag": q[2]})
            elif q[0]:
                item["notes"].append(q[0])
        library.append(item)

    kpis = []
    end = dt.date.fromisoformat(cfg["start_date"])
    month = f"{end.year}-{end.month + 2:02d}"
    for q in rows_of(wb["Revenue Impact"])[5:]:
        b = [txt(x) for x in q[1:7]]
        if b[0] and b[1] and b[0] != "Metric (monthly)" and not b[0].startswith("Note"):
            t = lambda s: "Needs your answer" if s == "ASK ME" else cap(s)
            kpis.append({"id": slug(b[0]), "label": b[0], "baseline": t(b[1]), "tag": b[4],
                         "targets": [{"name": "Day 90", "month": month, "text": t(b[3])}]})
    questions = []
    for q in rows_of(wb["Open Questions"])[4:]:
        if txt(q[2]):
            questions.append({"id": f"q{len(questions) + 1}", "about": txt(q[1]), "text": txt(q[2]), "answer": txt(q[3])})
    return {"weeks": weeks, "tasks": tasks, "library": library, "kpis": kpis, "questions": questions, "phases": phases, "proof": proof}


def read_blog(path, cfg, tasks):
    if not path:
        return []
    ids = {t["id"] for t in tasks}
    rows = rows_of(openpyxl.load_workbook(path, data_only=True).worksheets[0])
    col = {txt(h): i for i, h in enumerate(rows[0])}
    out = []
    for r in rows[1:]:
        g = lambda name: txt(r[col[name]]) if name in col else ""
        if not g("Blog title"):
            continue
        w = int(float(g("Week")))
        d = r[col["Publish date"]]
        link = g("Plan task")
        if link and link not in ids:
            raise SystemExit(f"{path.name}: week {w} points to plan task '{link}', which does not exist.")
        out.append({"id": f"{cfg['id']}-blog-w{w}", "kind": "blog", "from": w, "to": w, "title": g("Blog title"), "english": g("Title in English"),
                    "date": d.date().isoformat() if isinstance(d, dt.datetime) else monday(cfg, w).isoformat(), "type": g("Type"),
                    "search": g("Main search"), "also": [x.strip() for x in g("Also covers").split(", ") if x.strip()], "why": g("Why this topic"),
                    "evidence": g("Evidence"), "cover": [x.strip() for x in g("What to cover").split("\n") if x.strip()], "link": g("Link to page"),
                    "task": link, "owner": g("Owner"), "status": g("Status") or "To do", "mode": "Blog", "time": "", "done_when": "",
                    "steps": ["Collect the facts and examples.", "Write the draft.", "Have an expert check it.", "Publish it with date and author.",
                              "Add internal links and request indexing."]})
    seen = [b["id"] for b in out]
    if len(seen) != len(set(seen)):
        raise SystemExit(f"{path.name}: two blogs share the same week.")
    return out


def read_updates(path, cfg, tasks):
    """One page to improve per week. "Same task" shares its tick with a plan task; "Part of" keeps its own."""
    if not path:
        return []
    ids = {t["id"] for t in tasks}
    rows = rows_of(openpyxl.load_workbook(path, data_only=True).worksheets[0])
    col = {txt(h): i for i, h in enumerate(rows[0])}
    out = []
    for r in rows[1:]:
        g = lambda name: txt(r[col[name]]) if name in col else ""
        if not g("Page"):
            continue
        w = int(float(g("Week")))
        d = r[col["Update date"]]
        link, same = g("Plan task"), g("How it links") == "Same task"
        if link and link not in ids:
            raise SystemExit(f"{path.name}: week {w} points to plan task '{link}', which does not exist.")
        changes = [x.strip() for x in g("What to change").split("\n") if x.strip()]
        out.append({"id": f"{cfg['id']}-page-w{w}", "kind": "page", "from": w, "to": w, "title": g("Page name"), "page": g("Page"),
                    "date": d.date().isoformat() if isinstance(d, dt.datetime) else monday(cfg, w).isoformat(), "search": g("Main search"),
                    "also": g("Also aims at"), "why": g("Why this page now"), "evidence": g("Numbers before"), "title_now": g("Title now"),
                    "new_title": g("New title"), "new_description": g("New description"), "changes": changes if same else [],
                    "task": link if same else "", "part_of": "" if same else link, "owner": g("Owner"), "status": g("Status") or "To do",
                    "mode": "Page update", "time": "", "done_when": "", "steps": [] if same else changes})
    seen = [b["id"] for b in out]
    if len(seen) != len(set(seen)):
        raise SystemExit(f"{path.name}: two page updates share the same week.")
    return out


# ---------------------------------------------------------------- data folder

KIND = {"date": "daily", "day": "daily", "top queries": "queries", "query": "queries", "queries": "queries", "top pages": "pages",
        "page": "pages", "pages": "pages", "landing page": "pages", "filter": "filters"}


def num(v):
    if v is None or v == "":
        return 0.0
    if isinstance(v, (int, float)):
        return float(v)
    return float(str(v).replace("%", "").replace(",", "").strip() or 0)


def tables_in(path):
    """Yield (sheet or file name, rows) for a csv, zip or xlsx."""
    ext = path.suffix.lower()
    if ext == ".csv":
        yield path.name, list(csv.reader(io.StringIO(path.read_bytes().decode("utf-8-sig", "replace"))))
    elif ext == ".zip":
        with zipfile.ZipFile(path) as z:
            for n in z.namelist():
                if n.lower().endswith(".csv"):
                    yield n, list(csv.reader(io.StringIO(z.read(n).decode("utf-8-sig", "replace"))))
    elif ext == ".xlsx":
        for ws in openpyxl.load_workbook(path, data_only=True, read_only=True).worksheets:
            ws.reset_dimensions()
            yield ws.title, [list(r) for r in ws.iter_rows(values_only=True)]


def as_date(v):
    if isinstance(v, (dt.datetime, dt.date)):
        return v.strftime("%Y-%m-%d")
    m = re.match(r"\d{4}-\d{2}-\d{2}", txt(v))
    return m[0] if m else None


def read_export(path, cfg):
    """Return {'daily':{}, 'queries':[], 'pages':[]} or raise ValueError with a plain-language reason."""
    out, filters = {}, {}
    for name, rows in tables_in(path):
        rows = [r for r in rows if any(txt(c) for c in r)]
        if not rows:
            continue
        head = [txt(h).lower() for h in rows[0]]
        kind = KIND.get(head[0])
        if kind == "filters":
            filters = {txt(r[0]).lower(): txt(r[1]) for r in rows[1:]}
        elif any(h.endswith(" clicks") for h in head):
            raise ValueError("this is a comparison of two periods. Export one month without Compare.")
        elif kind and "clicks" in head and "impressions" in head:
            c, i, p = head.index("clicks"), head.index("impressions"), head.index("position")
            data = [(as_date(r[0]) if kind == "daily" else txt(r[0]), num(r[c]), num(r[i]), num(r[p])) for r in rows[1:] if txt(r[0])]
            out[kind] = [d for d in data if d[0]]
    if not out:
        raise ValueError("not a Search Console performance export (no Clicks and Impressions columns found).")
    for f in ("query", "page", "device", "search appearance"):
        if f in filters:
            raise ValueError(f"it was exported with a {f} filter on, so the totals are incomplete. Clear that filter and export again.")
    if filters:
        got = filters.get("country", "all countries")
        if got != cfg["country"]:
            raise ValueError(f"it covers {got}, but this project is measured on {cfg['country']}. Set the Country filter and export again.")
        kind = filters.get("search type", "Web")
        if not kind.lower().startswith("web"):
            raise ValueError(f"it is for search type {kind}, not Web.")
    return out


def month_of(path, folder, export):
    days = sorted(d[0] for d in export.get("daily", []))
    if days:
        return days[0][:7] if days[0][:7] == days[-1][:7] else None
    for part in (path.parent.name, path.stem):
        m = re.search(r"(20\d\d)-(0[1-9]|1[0-2])(?!-?\d)", part)
        if m:
            return m[0]
    return None


def read_data(folder, cfg):
    daily, months, files = {}, defaultdict(dict), []
    base = folder / "data"
    for p in sorted(x for x in base.rglob("*") if x.is_file()):
        name = p.relative_to(base).as_posix()
        if p.name.startswith((".", "~$")) or p.suffix.lower() in (".md", ".txt"):
            continue
        if p.suffix.lower() not in (".csv", ".zip", ".xlsx"):
            files.append({"name": name, "ok": False, "note": "Skipped: only .xlsx, .csv and .zip files are read."})
            continue
        try:
            ex = read_export(p, cfg)
        except Exception as e:  # a bad file must never take the whole dashboard down
            reason = str(e) if isinstance(e, ValueError) else f"could not be opened ({type(e).__name__})."
            files.append({"name": name, "ok": False, "note": "Skipped: " + reason})
            continue
        used = []
        for d, c, i, pos in ex.get("daily", []):
            daily[d] = (c, i, pos)
        if ex.get("daily"):
            ds = sorted(x[0] for x in ex["daily"])
            used.append(f"daily totals {ds[0]} to {ds[-1]}")
        m = month_of(p, folder, ex)
        for kind, word in (("queries", "searches"), ("pages", "pages")):
            if kind in ex:
                if m:
                    months[m][kind] = sorted(ex[kind], key=lambda r: (-r[1], -r[2], r[0]))[:ROW_CAP]
                    used.append(f"{len(months[m][kind]):,} {word} for {m}")
                else:
                    used.append(f"{word} not used, because the file does not cover exactly one month")
        files.append({"name": name, "ok": True, "note": cap("; ".join(used)) + "."})
    return daily, months, files


def agg(rows):
    c, i = sum(r[1] for r in rows), sum(r[2] for r in rows)
    return {"clicks": round(c), "impressions": round(i), "ctr": round(c / i * 100, 4) if i else None,
            "position": round(sum(r[2] * r[3] for r in rows) / i, 1) if i else None}


def report(cfg, plan, daily, months, files):
    by = defaultdict(list)
    for d, (c, i, p) in daily.items():
        by[d[:7]].append((d, c, i, p))
    totals = {}
    for m, rows in sorted(by.items()):
        y, mo = map(int, m.split("-"))
        t = agg(rows)
        t["days"], t["full"], t["until"] = len(rows), len(rows) >= calendar.monthrange(y, mo)[1], max(r[0] for r in rows)
        totals[m] = t
    pats = [(s["name"], re.compile(s["pattern"], re.I)) for s in cfg["sections"]]
    detail = {}
    for m, t in sorted(months.items()):
        d = {}
        if "pages" in t:
            groups = defaultdict(list)
            for r in t["pages"]:
                groups[next((n for n, rx in pats if rx.search(r[0])), "Other pages")].append(r)
            d["sections"] = {n: agg(v) for n, v in groups.items()}
        for kind in ("queries", "pages"):
            if kind in t:
                d[kind] = [[r[0], round(r[1]), round(r[2]), round(r[3], 1)] for r in t[kind]]
        detail[m] = d
    for k in plan["kpis"]:
        spec = next((s for s in cfg["kpis"] if s["match"].lower() in k["label"].lower()), None)
        if not spec:
            continue
        k.update(better=spec["better"], note=spec["note"], unit=spec["value"], auto={})
        inc = re.compile(spec["include"], re.I) if spec.get("include") else None
        exc = re.compile(spec["exclude"], re.I) if spec.get("exclude") else None
        for m, tot in totals.items():
            if not tot["full"]:
                continue
            if spec["source"] == "totals":
                k["auto"][m] = tot[spec["value"]]
            elif spec["source"] in months.get(m, {}):
                rows = [r for r in months[m][spec["source"]] if (not inc or inc.search(r[0])) and not (exc and exc.search(r[0]))]
                k["auto"][m] = agg(rows)[spec["value"]]
    missing = [s["match"] for s in cfg["kpis"] if not any(s["match"].lower() in k["label"].lower() for k in plan["kpis"])]
    if missing:
        raise SystemExit(f"{cfg['id']}: config.json has targets that are not in the plan: {missing}")
    for u in plan["updates"]:
        key = u["page"].rstrip("/")
        u["history"] = {}
        for m in sorted(months):
            hit = [r for r in months[m].get("pages", []) if re.sub(r"^https?://[^/]+", "", r[0]).rstrip("/") == key]
            if hit and totals.get(m, {}).get("full"):
                u["history"][m] = agg(hit)
    # Trim after the targets are calculated: the page shows top lists and movers, not all rows.
    for m, d in detail.items():
        for kind in ("queries", "pages"):
            if kind in d:
                top = sorted(d[kind], key=lambda r: (-r[1], -r[2]))[:60]
                seen = {r[0] for r in top}
                d[kind] = top + [r for r in sorted(d[kind], key=lambda r: -r[2])[:300] if r[0] not in seen]
    return {"totals": totals, "months": detail, "files": files}


# ---------------------------------------------------------------- write site

def build():
    cfg = json.loads((ROOT / "config.json").read_text(encoding="utf-8"))
    if OUT.exists():
        shutil.rmtree(OUT)
    shutil.copytree(ROOT / "site", OUT)
    (OUT / "data").mkdir()
    index = []
    for p in cfg["projects"]:
        folder = ROOT / "projects" / p["id"]
        main, blog, pages = plan_files(folder)
        plan = {"ipg-playbook": read_ipg, "money-map": read_money_map}[p["plan_format"]](main, p)
        plan["blogs"] = read_blog(blog, p, plan["tasks"])
        plan["updates"] = read_updates(pages, p, plan["tasks"])
        daily, months, files = read_data(folder, p)
        plan["report"] = report(p, plan, daily, months, files)
        meta = {k: p.get(k) for k in ("id", "name", "full_name", "site", "country", "start_date", "start_date_assumed", "click_target")}
        state_file = ROOT / "state" / f"{p['id']}.json"
        plan.update(meta, plan_file=main.name, blog_file=blog.name if blog else "",
                    state=json.loads(state_file.read_text(encoding="utf-8")) if state_file.exists() else {})
        (OUT / "data" / f"{p['id']}.json").write_text(json.dumps(plan, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        index.append(meta)
        bad = [f for f in files if not f["ok"]]
        print(f"{p['name']}: {len(plan['tasks'])} tasks, {sum(len(t['steps']) for t in plan['tasks'])} steps, {len(plan['blogs'])} blogs, {len(plan['updates'])} page updates, "
              f"{len(plan['library'])} reference items, {len(files) - len(bad)} data files read, {len(bad)} skipped")
        for f in bad:
            print(f"   {f['name']}: {f['note']}")
    site = {"title": cfg["title"], "projects": index, "repo": os.environ.get("GITHUB_REPOSITORY", ""), "branch": os.environ.get("GITHUB_REF_NAME", "main"),
            "built": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")}
    (OUT / "data" / "site.json").write_text(json.dumps(site, ensure_ascii=False), encoding="utf-8")
    (OUT / ".nojekyll").write_text("")


if __name__ == "__main__":
    build()
    if "--serve" in sys.argv:
        import functools
        from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

        class H(SimpleHTTPRequestHandler):
            def end_headers(self):
                self.send_header("Cache-Control", "no-store")
                super().end_headers()

            def log_message(self, *a):
                pass

        port = int(os.environ.get("PORT", 8795))
        print(f"Preview: http://localhost:{port}  (close this window to stop)")
        ThreadingHTTPServer(("127.0.0.1", port), functools.partial(H, directory=str(OUT))).serve_forever()
