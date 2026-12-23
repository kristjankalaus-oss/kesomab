# KesOmab — Kellele kuulub sinu ostukorv?

Veebirakendus toodete ja toiduainete tegelike omanike kontrollimiseks ning kohalike Eesti alternatiivide leidmiseks.

## Käivitamine kohapeal

```bash
cd /home/krissom/.gemini/antigravity/scratch/kesomab
npm start
```

Ava brauseris: **http://127.0.0.1:3457**

## Avaldamine Renderis

```bash
cd /home/krissom/.gemini/antigravity/scratch/kesomab
gh repo create kesomab --public --source=. --remote=origin --push
```

Seejärel vali Renderis **New + → Web Service** (või **Blueprint**), vali repo `kesomab`, regioon `Frankfurt (EU Central)`, lisa `GEMINI_API_KEY` ja `ADMIN_TOKEN` ning vajuta **Deploy web service**.
