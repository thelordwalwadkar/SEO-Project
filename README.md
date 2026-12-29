# SEO Command Centre

One dashboard for two separate projects: IPG and WorldEmp. It holds the 90-day plans, a weekly blog plan, a weekly page update plan, targets and monthly reports.

## Before you publish: who can see it

- On a free GitHub account the repository must be public. Then **everyone can see the page and all files in it**, including the plans and the Search Console data. The page asks Google not to list it, but the repository itself can still be found.
- With GitHub Pro you can keep the repository private. The page link still works for anyone who has it, but the files stay hidden. People without an editing key then see new ticks after the daily update, not straight away.

## Put it live (once, about 5 minutes)

This folder is already linked to the repository `thelordwalwadkar/SEO-Project`.

1. On github.com open the repository, go to **Settings > Pages**, and set **Source** to **GitHub Actions**.
2. Open GitHub Desktop with **SEO-Project** selected. Type a short summary, click **Commit to main**, then **Push origin**.
3. The dashboard publishes itself. After a minute or two it is at https://thelordwalwadkar.github.io/SEO-Project/

If the first run on the **Actions** tab shows a red cross, check step 1, then open the run and click **Re-run all jobs**.

## Tick off tasks

1. Open the link and click **Sign in to edit**. Follow the four steps shown there to make an editing key. You do this once per browser.
2. Tick tasks and steps, change status or owner, add notes. It says "Saved for everyone" when it is stored.

People without a key can look but not change anything. The key lasts up to a year; make a new one when it expires.

## Monthly report

1. In Search Console open **Performance > Search results**. Set the date to one full month and the country to **Netherlands**. No other filters, no Compare.
2. Click **Export** and choose Excel or CSV.
3. On github.com open `projects/ipg/data` or `projects/worldemp/data`, click **Add file > Upload files**, drop the file in and click **Commit changes**.

About a minute later the report and the targets are updated. Do not rename or open the file first. If a file cannot be used, the Report page says why.

## Change a plan

Edit the Excel file in `projects/<project>/plan` and upload it under the same name. Ticks are linked to week and task number, so change the text freely but do not renumber tasks. Each plan folder holds one plan, one file with "blog" in its name and one with "page-update" in its name.

`config.json` holds the start dates, the target definitions and the groups of pages used in the report.

## Try it on your own computer

Double-click `preview.bat`. Ticks you make there stay in that browser and do not go online. Add `?today=2027-02-10` before the `#` in the address to see how another week looks.

## How it works

`build.py` reads the plans and data and writes the page. GitHub runs it after every upload and once a day. Progress is stored in `state/ipg.json` and `state/worldemp.json`; every change is a commit, so you can always look back or undo.
