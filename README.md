# PALMS member directory

A small website for viewing PALMS members stored in MongoDB. It supports name search, chapter/RGO/RRI filters, adding and deleting records, and importing an Excel workbook.

## Run the website

1. Start the local MongoDB service.
2. From this folder, run `pnpm install` once to install the packages.
3. Run `pnpm start` and keep that terminal open.
4. Open [http://localhost:3000](http://localhost:3000).

The app reads MongoDB settings from `.env`. The default example settings use `mongodb://localhost:27017/`, database `dashboard`, and collection `excel`. Copy `.env.example` to `.env` if setting up a new copy of the project.

## Import the Excel workbook

Use **Import Excel** on the website and choose the workbook. The importer reads the `Report` sheet, or the first sheet if `Report` is missing. It maps the chapter, name, and PALMS metric columns into member records, skips rows without a chapter and first and last name, and skips visitor rows.

Records are matched by chapter, first name, and last name. Reimporting updates matching records and adds new ones. This project also includes `pnpm run import`, which reads the workbook at the path configured near the bottom of `server.js` and imports it without using the website.

## Project files

- `server.js` connects to MongoDB, reads Excel files, and provides the website's API.
- `public/index.html` contains the page layout and dialogs.
- `public/styles.css` contains the page styling.
- `public/app.js` loads member records and handles filters and form actions.
- `.env` contains local connection settings and should remain private.
- `.env.example` documents the settings needed for a new setup.
- `Region_Summary_PALMS_Report_15-12-2026_11-15_AM.xls` is the supplied workbook used for imports.
- `pnpm-lock.yaml` records dependency versions for repeatable installs.

The browser receives immediate updates for changes made through the website. When a connected page is open, the server also checks MongoDB every two seconds for changes made directly in Compass.
