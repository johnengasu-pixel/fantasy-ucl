# Champions Fantasy (دورة ابطال اوروبا)
Static site (`public/`) + one serverless function (`api/register.js`). No dependencies.

## Deploy
1. `npm i -g vercel` then, in this folder: `vercel` (then `vercel --prod`).
   Or push to GitHub and import the repo at vercel.com/new (Framework: Other, Output Directory: `public`).
2. Storage: Vercel dashboard -> Storage -> Marketplace -> **Upstash Redis** -> connect to the project.
   It injects `KV_REST_API_URL` / `KV_REST_API_TOKEN` automatically. Redeploy.
   (Without it, registrations go to temporary memory and are lost.)
3. View registrations: Upstash console -> keys `user:<id>`, set `users`.

## Admin
Visit `/admin`. Set these in Vercel -> Settings -> Environment Variables, then redeploy:
- `ADMIN_PASSWORD` - your login password (long, unique)
- `ADMIN_SECRET`   - random string for signing sessions (`openssl rand -hex 32`)
Without them the admin API stays disabled.
