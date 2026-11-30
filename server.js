const express = require('express');
const path = require('path');
const { MongoClient } = require('mongodb');

const app = express();
const PORT = process.env.PORT || 3000;

const MONGO_URI = process.env.MONGO_URI || 'mongodb+srv://Danieloo:Danielek2012@cluster0.xsz4tl3.mongodb.net/';
const DB_NAME = process.env.DB_NAME || 'autobump_network';
const CLIENT_ID = process.env.CLIENT_ID || '1576679464367169758';

const INVITE_URL = `https://discord.com/api/oauth2/authorize?client_id=${CLIENT_ID}&permissions=8&scope=bot%20applications.commands`;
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

async function initDB() {
    await mongoClient.connect();
    const db = mongoClient.db(DB_NAME);
    guildsCol = db.collection('guilds');
    globalCol = db.collection('global_config');
    usersCol = db.collection('users');
}

app.use(express.static(path.join(__dirname, 'public')));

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
