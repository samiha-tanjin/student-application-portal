# Board Admission Portal

Admission form (Bangladesh Technical Education Board style) with review, save, print and
student copy. Express API + Postgres. Runs on Vercel or on your own computer.

- `public/index.html`: the form (served by Vercel's CDN)
- `server.js`: the API (runs as a Vercel Function; exports the Express app)
- Data: Postgres (Neon). Photos and documents are stored in the database too, so they stay private.

## Deploy on Vercel

1. Push this repo to GitHub, then in Vercel choose **Add New > Project** and import it.
   No build settings are needed.
2. In the project, open **Storage > Create Database > Neon (Postgres)**, pick a region near
   your users, and connect it to this project. Vercel adds `DATABASE_URL` for you.
3. Open **Settings > Environment Variables** and add `ADMIN_TOKEN` with a long random secret
   (use at least 32 characters). Tick Production, Preview and Development.
4. **Redeploy** (Deployments > the latest one > Redeploy) so the variables take effect.
5. Open your `*.vercel.app` address and submit a test form. The tables are created automatically.

## Run on your computer

    npm install

Create a `.env` file (never commit it):

    DATABASE_URL=postgres://user:password@host/dbname
    ADMIN_TOKEN=choose-a-long-secret

Then `npm start` and open http://localhost:3000. To use the same database as Vercel run
`vercel env pull .env`.

## Viewing the data (admin)

Replace the address with your Vercel address (or http://localhost:3000).

    curl -H "Authorization: Bearer $ADMIN_TOKEN" https://YOUR-APP.vercel.app/api/students
    curl -H "Authorization: Bearer $ADMIN_TOKEN" https://YOUR-APP.vercel.app/api/students.csv -o students.csv
    curl -H "Authorization: Bearer $ADMIN_TOKEN" https://YOUR-APP.vercel.app/api/students/1/files/photo -o photo.jpg

File kinds are `photo`, `doc1` and `doc2`. You can also browse the tables in the Neon console
(Vercel > Storage > your database > Open in Neon).

## Notes

- Requests are limited to 4.5 MB on Vercel. The form shrinks photos and documents to fit.
- Rate limits are per server instance, so treat them as best-effort. Add a Vercel Firewall
  rate-limit rule for `/api/students` for a hard limit.
- The page is public: anyone with the link can submit. Only the admin endpoints need the token.
- Neon's free plan has 1 GB of storage (about 500 to 1000 applications with attachments).
  Back up the database regularly and keep `ADMIN_TOKEN` private.
- Duplicate rule: same English name, date of birth and mobile number.