const express = require('express');
const crypto = require('crypto');
const path = require('path');
const { MongoClient } = require('mongodb');

const app = express();
const PORT = process.env.PORT || 3000;

const MONGO_URI = process.env.MONGO_URI || 'mongodb+srv://Danieloo:Danielek2012@cluster0.xsz4tl3.mongodb.net/';
const DB_NAME = process.env.DB_NAME || 'autobump_network';

const CLIENT_ID = process.env.CLIENT_ID || '1576679464367169758';
const CLIENT_SECRET = process.env.CLIENT_SECRET || 'WKLEJ_TUTAJ_CLIENT_SECRET_Z_DEV_PORTAL';
const REDIRECT_URI = process.env.REDIRECT_URI || `http://localhost:${PORT}/auth/callback`;

const INVITE_URL = `https://discord.com/api/oauth2/authorize?client_id=${CLIENT_ID}&permissions=8&scope=bot%20applications.commands`;
const DISCORD_API = 'https://discord.com/api/v10';
const ADMIN_PERMISSION_BIT = 0x8n;
const DEFAULT_INTERVAL_MINUTES = 120;

const ALLOWED_CATEGORIES = [
    'Społeczność',
    'Gaming',
    'Anime',
    'Ekonomia / Sklep',
    'Technologia'
];

const mongoClient = new MongoClient(MONGO_URI);
let guildsCol;
let globalCol;
let usersCol;
let sessionsCol;

async function initDB() {
    await mongoClient.connect();
    const db = mongoClient.db(DB_NAME);
    guildsCol = db.collection('guilds');
    globalCol = db.collection('global_config');
    usersCol = db.collection('users');
    sessionsCol = db.collection('web_sessions');

    await sessionsCol.createIndex({ token: 1 }, { unique: true });
    await sessionsCol.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
}

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

function parseCookies(req) {
    const header = req.headers.cookie || '';
    const out = {};
    for (const part of header.split(';')) {
        const idx = part.indexOf('=');
        if (idx === -1) continue;
        const k = part.slice(0, idx).trim();
        const v = decodeURIComponent(part.slice(idx + 1).trim());
        out[k] = v;
    }
    return out;
}

async function getSession(req) {
    const cookies = parseCookies(req);
    const token = cookies.ab_session;
    if (!token) return null;
    const session = await sessionsCol.findOne({ token });
    if (!session || session.expiresAt < new Date()) return null;
    return session;
}

function hasAdminPermission(permissionsStr) {
    try {
        const perms = BigInt(permissionsStr || '0');
        return (perms & ADMIN_PERMISSION_BIT) === ADMIN_PERMISSION_BIT;
    } catch {
        return false;
    }
}

app.get('/auth/discord', (req, res) => {
    const state = crypto.randomBytes(16).toString('hex');
    const params = new URLSearchParams({
        client_id: CLIENT_ID,
        redirect_uri: REDIRECT_URI,
        response_type: 'code',
        scope: 'identify guilds',
        state
    });

    res.setHeader('Set-Cookie', `oauth_state=${state}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600`);
    res.redirect(`https://discord.com/oauth2/authorize?${params.toString()}`);
});

app.get('/auth/callback', async (req, res) => {
    try {
        const { code, state } = req.query;
        const cookies = parseCookies(req);

        if (!code || !state || state !== cookies.oauth_state) {
            return res.status(400).send('Nieprawidłowy stan sesji OAuth2. Spróbuj zalogować się ponownie.');
        }

        const tokenRes = await fetch(`${DISCORD_API}/oauth2/token`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
                client_id: CLIENT_ID,
                client_secret: CLIENT_SECRET,
                grant_type: 'authorization_code',
                code: String(code),
                redirect_uri: REDIRECT_URI
            })
        });

        const tokenData = await tokenRes.json();
        if (!tokenRes.ok || !tokenData.access_token) {
            return res.status(401).send('Nie udało się pobrać tokenu z Discorda.');
        }

        const authHeader = { Authorization: `Bearer ${tokenData.access_token}` };
        const [userRes, guildsRes] = await Promise.all([
            fetch(`${DISCORD_API}/users/@me`, { headers: authHeader }),
            fetch(`${DISCORD_API}/users/@me/guilds`, { headers: authHeader })
        ]);

        if (!userRes.ok || !guildsRes.ok) {
            return res.status(401).send('Nie udało się pobrać profilu lub listy serwerów.');
        }

        const discordUser = await userRes.json();
        const discordGuilds = await guildsRes.json();

        const adminGuilds = (Array.isArray(discordGuilds) ? discordGuilds : [])
            .filter(g => g.owner || hasAdminPermission(g.permissions));

        const adminGuildIds = adminGuilds.map(g => g.id);
        const sessionToken = crypto.randomBytes(24).toString('hex');
        const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

        await sessionsCol.insertOne({
            token: sessionToken,
            user: {
                id: discordUser.id,
                username: discordUser.global_name || discordUser.username,
                avatar: discordUser.avatar
                    ? `https://cdn.discordapp.com/avatars/${discordUser.id}/${discordUser.avatar}.png?size=128`
                    : null
            },
            adminGuildIds,
            adminGuildsMeta: adminGuilds.map(g => ({
                id: g.id,
                name: g.name,
                icon: g.icon
                    ? `https://cdn.discordapp.com/icons/${g.id}/${g.icon}.png?size=128`
                    : null
            })),
            expiresAt
        });

        res.setHeader('Set-Cookie', [
            `ab_session=${sessionToken}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${7 * 24 * 3600}`,
            'oauth_state=; Path=/; HttpOnly; Max-Age=0'
        ]);
        res.redirect('/');
    } catch (err) {
        console.error('Błąd /auth/callback:', err);
        res.status(500).send('Wystąpił błąd podczas logowania przez Discord.');
    }
});

app.post('/auth/logout', async (req, res) => {
    const cookies = parseCookies(req);
    if (cookies.ab_session) {
        await sessionsCol.deleteOne({ token: cookies.ab_session }).catch(() => null);
    }
    res.setHeader('Set-Cookie', 'ab_session=; Path=/; HttpOnly; Max-Age=0');
    res.json({ ok: true });
});

app.get('/api/me', async (req, res) => {
    try {
        const session = await getSession(req);
        if (!session) {
            return res.json({ loggedIn: false });
        }

        const managedDocs = session.adminGuildIds?.length
            ? await guildsCol.find({ guildId: { $in: session.adminGuildIds } }).toArray()
            : [];
        const docMap = new Map(managedDocs.map(d => [d.guildId, d]));

        const serversForUser = (session.adminGuildsMeta || session.adminGuildIds.map(id => ({ id, name: id, icon: null }))).map(meta => {
            const doc = docMap.get(meta.id);
            return {
                guildId: meta.id,
                name: doc?.name || meta.name || `Serwer ${meta.id}`,
                icon: doc?.icon || meta.icon || null,
                hasBot: Boolean(doc),
                memberCount: doc?.memberCount || 0,
                enabled: Boolean(doc?.enabled),
                bannedFromPartner: Boolean(doc?.bannedFromPartner),
                category: ALLOWED_CATEGORIES.includes(doc?.category) ? doc.category : 'Społeczność',
                partnerDescription: doc?.partnerDescription || '',
                bumpCount: doc?.bumpCount || 0,
                inviteUrl: `${INVITE_URL}&guild_id=${meta.id}`
            };
        });

        res.json({
            loggedIn: true,
            user: session.user,
            categories: ALLOWED_CATEGORIES,
            managedServers: serversForUser
        });
    } catch (err) {
        console.error('Błąd /api/me:', err);
        res.status(500).json({ error: 'Błąd pobierania sesji' });
    }
});

app.post('/api/servers/:guildId/settings', async (req, res) => {
    try {
        const session = await getSession(req);
        if (!session) {
            return res.status(401).json({ error: 'Musisz być zalogowany przez Discord.' });
        }

        const { guildId } = req.params;
        if (!session.adminGuildIds?.includes(guildId)) {
            return res.status(403).json({ error: 'Brak uprawnień administratora dla tego serwera.' });
        }

        const existing = await guildsCol.findOne({ guildId });
        if (!existing) {
            return res.status(404).json({ error: 'Najpierw dodaj bota na ten serwer.' });
        }

        const rawDesc = String(req.body?.description || '').trim();
        const rawCategory = String(req.body?.category || 'Społeczność').trim();

        if (rawDesc.length > 300) {
            return res.status(400).json({ error: 'Opis może mieć maksymalnie 300 znaków.' });
        }

        const inviteRegex = /(discord\.gg\/|discord\.com\/invite\/|discordapp\.com\/invite\/)/i;
        if (inviteRegex.test(rawDesc)) {
            return res.status(400).json({ error: 'Nie wklejaj linków zaproszeń w opisie — bot dodaje je automatycznie.' });
        }

        const category = ALLOWED_CATEGORIES.includes(rawCategory) ? rawCategory : 'Społeczność';

        await guildsCol.updateOne(
            { guildId },
            {
                $set: {
                    partnerDescription: rawDesc || null,
                    category
                }
            }
        );

        res.json({ ok: true, partnerDescription: rawDesc, category });
    } catch (err) {
        console.error('Błąd zapisu ustawień:', err);
        res.status(500).json({ error: 'Nie udało się zapisać zmian w MongoDB.' });
    }
});

app.get('/api/overview', async (req, res) => {
    try {
        const search = (req.query.q || '').trim().toLowerCase();
        const category = (req.query.category || '').trim();
        const sortBy = req.query.sort === 'members' ? { memberCount: -1 } : { lastRun: -1 };

        const globalCfg = (await globalCol.findOne({ _id: 'main' })) || {
            totalBumpsSent: 0,
            partnerPostsSent: 0
        };

        const rawServers = await guildsCol
            .find({
                enabled: true,
                bannedFromPartner: { $ne: true }
            })
            .sort(sortBy)
            .limit(100)
            .toArray();

        const filteredServers = rawServers
            .map((s) => ({
                guildId: s.guildId,
                name: s.name || `Serwer ${s.guildId}`,
                icon: s.icon || null,
                memberCount: s.memberCount || 0,
                bumpCount: s.bumpCount || 0,
                lastRun: s.lastRun || 0,
                intervalMinutes: s.intervalMinutes || DEFAULT_INTERVAL_MINUTES,
                category: ALLOWED_CATEGORIES.includes(s.category) ? s.category : 'Społeczność',
                description: s.partnerDescription || 'Społeczność połączona z siecią Autobump — dołącz i bumpuj razem z nami!',
                inviteUrl: s.inviteUrl || null
            }))
            .filter((srv) => {
                if (category && category !== 'Wszystkie' && srv.category !== category) {
                    return false;
                }
                if (!search) return true;
                return (
                    srv.name.toLowerCase().includes(search) ||
                    srv.description.toLowerCase().includes(search) ||
                    srv.category.toLowerCase().includes(search) ||
                    srv.guildId.toLowerCase().includes(search)
                );
            });

        const topBumpers = await usersCol
            .find({})
            .sort({ points: -1, bumps: -1 })
            .limit(10)
            .toArray();

        const allGuilds = await guildsCol.find({}).toArray();
        const totalMembers = allGuilds.reduce((acc, g) => acc + (g.memberCount || 0), 0);

        res.json({
            inviteUrl: INVITE_URL,
            categories: ['Wszystkie', ...ALLOWED_CATEGORIES],
            stats: {
                serversCount: allGuilds.length,
                activeServersCount: rawServers.length,
                totalMembers,
                totalBumpsSent: globalCfg.totalBumpsSent || 0,
                partnerPostsSent: globalCfg.partnerPostsSent || 0
            },
            servers: filteredServers,
            topBumpers: topBumpers.map((u) => ({
                userId: u.userId,
                username: u.username || `Gracz ${u.userId}`,
                points: u.points || 0,
                bumps: u.bumps || 0,
                streak: u.streak || 0
            }))
        });
    } catch (err) {
        console.error('Błąd /api/overview:', err);
        res.status(500).json({ error: 'Błąd pobierania danych z MongoDB' });
    }
});

initDB()
    .then(() => {
        app.listen(PORT, () => {
            console.log(`Strona Autobump działa pod adresem http://localhost:${PORT}`);
        });
    })
    .catch((err) => {
        console.error('Błąd połączenia z MongoDB:', err);
        process.exit(1);
    });
