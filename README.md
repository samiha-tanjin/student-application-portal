# Student Registration Portal

React front end (`public/index.html`) + Node.js/Express API + SQLite database.

## Run

    npm install
    ADMIN_TOKEN=choose-a-long-secret npm start

Open http://localhost:3000. Requires Node 18+.

## How it works

1. The student fills the form (draft is kept in the browser).
2. "Review answers" validates, then "Save and continue" POSTs to `/api/students`.
3. The server validates again, stores the row in `students.db` and returns a registration number (REG-2026-00001).
4. The printable form shows that number. Refreshing the page keeps the printout until "Start a new form".

## Viewing the data

    curl -H "Authorization: Bearer $ADMIN_TOKEN" http://localhost:3000/api/students
    curl -H "Authorization: Bearer $ADMIN_TOKEN" http://localhost:3000/api/students.csv -o students.csv

Or open `students.db` in DB Browser for SQLite.

## Settings (environment variables)

- PORT: default 3000
- DB_FILE: path of the database file, default ./students.db
- ADMIN_TOKEN: required for the admin endpoints (they are disabled without it)

## Before going live

- Serve over HTTPS (for example behind Nginx or Caddy) because the form holds personal data.
- Back up `students.db` regularly and keep it out of public folders.
- Duplicate emails are rejected. Change the UNIQUE rule in `server.js` if that is not what you want.
