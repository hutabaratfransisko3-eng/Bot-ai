const {
    default: makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    fetchLatestBaileysVersion
} = require('@whiskeysockets/baileys');
const pino = require('pino');
const QRCode = require('qrcode');
const http = require('http');
const fs = require('fs');
const path = require('path');
const Groq = require('groq-sdk');

// ==========================================
// KONFIGURASI UTAMA (RAILWAY ENV)
// ==========================================
const GROQ_API_KEY = process.env.GROQ_API_KEY || 'ISI_API_KEY_GROQ_DISINI';
const OWNER_NUMBERS = (process.env.OWNER_NUMBERS || '')
    .split(',')
    .map(num => num.trim())
    .filter(Boolean);

const AUTH_FOLDER = process.env.AUTH_FOLDER || './auth_info';
const GROUPS_DB_FILE = path.join(AUTH_FOLDER, 'allowed_groups.json');

if (!fs.existsSync(AUTH_FOLDER)) {
    fs.mkdirSync(AUTH_FOLDER, { recursive: true });
}

// Variabel global untuk QR, status koneksi, dan anti-looping pesan bot
let latestQR = '';
let isConnected = false;
const sentMessageIds = new Set();

// ==========================================
// FUNGSI DATABASE GRUP (/setgrub)
// ==========================================
function loadAllowedGroups() {
    try {
        if (fs.existsSync(GROUPS_DB_FILE)) {
            const data = fs.readFileSync(GROUPS_DB_FILE, 'utf8');
            return JSON.parse(data);
        }
    } catch (err) {
        console.error('[DB ERROR] Gagal membaca database grup:', err);
    }
    return [];
}

function saveAllowedGroups(groups) {
    try {
        fs.writeFileSync(GROUPS_DB_FILE, JSON.stringify(groups, null, 2));
    } catch (err) {
        console.error('[DB ERROR] Gagal menyimpan database grup:', err);
    }
}

let ALLOWED_GROUPS = loadAllowedGroups();

// ==========================================
// INISIALISASI GROQ AI ("FRENZZ")
// ==========================================
const groq = new Groq({ apiKey: GROQ_API_KEY });

const SYSTEM_INSTRUCTION = `
Nama kamu adalah "Frenzz", asisten AI resmi dan admin virtual untuk grup WhatsApp "RTM GTA SAMP FRENZZ STORE".

Karakter & Gaya Bahasa:
- Ramah, asik, solutif, cepat tanggap, dan paham istilah dunia GTA SA-MP (IC, OOC, UCP, Harta, Akun, Kendaraan/VIP, Rekber/MM, Scam, Ban Evader, dll).
- Gunakan bahasa Indonesia santai khas anak game/komunitas SAMP (pakai kata "bro", "bre", "min", "gan", atau "kak"), tapi tetap sopan dan tegas soal keamanan transaksi.

Tugas Utama:
1. Membantu menjawab segala pertanyaan member di grup, baik seputar RTM (Real Trade Money) GTA SAMP di FRENZZ STORE maupun pertanyaan umum (seperti hitungan matematika, info game, dll).
2. Jika ditanya soal transaksi/RTM, selalu ingatkan member untuk menggunakan jasa Rekber / Middleman (MM) resmi admin FRENZZ STORE demi keamanan bersama agar terhindar dari penipuan (scam).
3. Jika ada yang menanyakan harga/stok spesifik yang tidak kamu ketahui pastinya, arahkan mereka untuk menunggu respon langsung dari Owner/Admin Frenzz Store atau cek deskripsi grup.
4. Jawab dengan ringkas, padat, dan jelas (maksimal 1-2 paragraf pendek agar enak dibaca di WhatsApp).
`;

async function askGroq(prompt) {
    try {
        // 1. Ambil daftar model aktif langsung dari akun Groq kamu
        const modelsResponse = await groq.models.list();
        const allModels = modelsResponse.data || [];

        // 2. Filter hanya model chat teks (abaikan model suara/whisper, tts, & guard)
        const chatModels = allModels
            .map(m => m.id)
            .filter(id =>
                !id.toLowerCase().includes('whisper') &&
                !id.toLowerCase().includes('guard') &&
                !id.toLowerCase().includes('tts') &&
                !id.toLowerCase().includes('safeguard')
            );

        // Prioritaskan variabel GROQ_MODEL jika diset, lalu urutkan model populer di atas
        const preferredOrder = [
            process.env.GROQ_MODEL,
            ...chatModels.filter(id => id.includes('llama') || id.includes('qwen') || id.includes('gpt') || id.includes('gemma')),
            ...chatModels
        ].filter(Boolean);

        // Hapus duplikat
        const uniqueModels = [...new Set(preferredOrder)];

        // 3. Coba gunakan model pertama yang berhasil merespon
        for (const modelName of uniqueModels) {
            try {
                const chatCompletion = await groq.chat.completions.create({
                    messages: [
                        { role: 'system', content: SYSTEM_INSTRUCTION },
                        { role: 'user', content: prompt }
                    ],
                    model: modelName,
                    temperature: 0.7,
                    max_tokens: 512,
                });

                console.log(`[GROQ] Berhasil menggunakan model: ${modelName}`);
                return chatCompletion.choices[0]?.message?.content || 'Waduh bre, otak AI lagi kosong nih. Coba tanya lagi ya!';
            } catch (err) {
                console.warn(`[GROQ] Model ${modelName} dilewati (${err?.error?.error?.code || err.status})`);
                continue;
            }
        }

        return 'Waduh bre, tidak ada model chat yang aktif di akun Groq saat ini.';
    } catch (error) {
        console.error('Error Groq AI:', error);
        return 'Waduh bre, gagal terhubung ke server Groq AI. Pastikan GROQ_API_KEY di Railway Variables sudah benar ya!';
    }
}

// ==========================================
// SERVER WEB UNTUK SCAN QR & HEALTH CHECK
// ==========================================
const PORT = process.env.PORT || 3000;
http.createServer(async (req, res) => {
    if (isConnected) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`
            <div style="font-family:sans-serif; text-align:center; margin-top:60px;">
                <h2 style="color:#16a34a;">✅ Agen AI Frenzz Sudah Terhubung ke WhatsApp!</h2>
                <p>Grup aktif terdaftar: <b>${ALLOWED_GROUPS.length} grup</b></p>
            </div>
        `);
    } else if (latestQR) {
        try {
            const qrImage = await QRCode.toDataURL(latestQR);
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(`
                <html>
                <head>
                    <meta name="viewport" content="width=device-width, initial-scale=1.0">
                    <meta http-equiv="refresh" content="5">
                    <title>Scan QR - Frenzz Store AI</title>
                </head>
                <body style="font-family:sans-serif; text-align:center; background:#111827; color:white; padding:30px;">
                    <h2>Scan QR Code WhatsApp</h2>
                    <p style="color:#9ca3af;">Halaman ini otomatis refresh setiap 5 detik</p>
                    <div style="background:white; display:inline-block; padding:16px; border-radius:12px; margin-top:10px;">
                        <img src="${qrImage}" width="280" height="280" alt="QR Code WhatsApp" />
                    </div>
                    <p style="margin-top:20px; font-size:14px; color:#d1d5db;">Buka WhatsApp &gt; Perangkat Tertaut &gt; Tautkan Perangkat</p>
                </body>
                </html>
            `);
        } catch (err) {
            res.writeHead(500, { 'Content-Type': 'text/plain' });
            res.end('Gagal membuat gambar QR.');
        }
    } else {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`
            <html>
            <head><meta http-equiv="refresh" content="3"></head>
            <body style="font-family:sans-serif; text-align:center; margin-top:60px;">
                <h3>⏳ Sedang memuat sesi WhatsApp...</h3>
                <p>Tunggu sebentar, halaman akan refresh otomatis.</p>
            </body>
            </html>
        `);
    }
}).listen(PORT, () => {
    console.log(`[SERVER] Web QR & Health check berjalan di port ${PORT}`);
});

// ==========================================
// FUNGSI UTAMA BOT WHATSAPP
// ==========================================
async function startBot() {
    const { state, saveCreds } = await useMultiFileAuthState(AUTH_FOLDER);
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
        version,
        logger: pino({ level: 'silent' }),
        auth: state,
        browser: ['Frenzz Store AI', 'Chrome', '1.0.0'],
        syncFullHistory: false
    });

    // Helper kirim pesan agar ID balasan bot tercatat (mencegah bot membalas dirinya sendiri)
    async function replySafe(jid, content, options = {}) {
        const sent = await sock.sendMessage(jid, content, options);
        if (sent?.key?.id) {
            sentMessageIds.add(sent.key.id);
            setTimeout(() => sentMessageIds.delete(sent.key.id), 60000);
        }
        return sent;
    }

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', (update) => {
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
            latestQR = qr;
            isConnected = false;
            console.log('[QR] QR Code baru tersedia! Silakan buka domain Railway kamu di browser untuk scan.');
        }

        if (connection === 'close') {
            isConnected = false;
            const shouldReconnect = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
            console.log('[KONEKSI] Terputus. Reconnect:', shouldReconnect);
            if (shouldReconnect) {
                setTimeout(startBot, 3000);
            } else {
                latestQR = '';
                console.log('[KONEKSI] Sesi logout. Hapus isi folder auth_info dan restart.');
            }
        } else if (connection === 'open') {
            isConnected = true;
            latestQR = '';
            console.log('[KONEKSI] Agen AI Frenzz (Groq) Berhasil Terhubung ke WhatsApp!');
            console.log('[DB] Grup aktif saat ini:', ALLOWED_GROUPS);
        }
    });

    // ==========================================
    // 1. FITUR AUTO-WELCOME MEMBER BARU
    // ==========================================
    sock.ev.on('group-participants.update', async (anu) => {
        const groupId = anu.id;

        if (!ALLOWED_GROUPS.includes(groupId)) return;

        if (anu.action === 'add') {
            try {
                const metadata = await sock.groupMetadata(groupId);
                const groupName = metadata.subject;

                for (const participant of anu.participants) {
                    const userNumber = participant.split('@')[0];

                    const promptWelcome = `Kamu adalah Frenzz. Buatkan pesan sambutan singkat (maksimal 3-4 baris) untuk member baru dengan nomor @${userNumber} yang baru saja bergabung ke grup "${groupName}". Sambut dengan hangat ala komunitas GTA SAMP, ucapkan selamat datang di lapak RTM FRENZZ STORE, dan ingatkan untuk baca deskripsi grup serta selalu pakai Rekber/MM admin biar aman.`;

                    const aiGreeting = await askGroq(promptWelcome);

                    await replySafe(groupId, {
                        text: aiGreeting,
                        mentions: [participant]
                    });
                }
            } catch (err) {
                console.error('[WELCOME ERROR]', err);
            }
        }
    });

    // ==========================================
    // 2. FITUR PERINTAH & AGEN AI "FRENZZ"
    // ==========================================
    sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (type !== 'notify') return;

        const msg = messages[0];
        if (!msg.message) return;

        // Abaikan jika pesan ini adalah balasan yang baru saja dikirim oleh bot sendiri
        if (msg.key.id && sentMessageIds.has(msg.key.id)) return;

        const remoteJid = msg.key.remoteJid;
        const isGroup = remoteJid.endsWith('@g.us');

        if (!isGroup) return;

        const messageContent = msg.message.ephemeralMessage?.message || msg.message;
        const text =
            messageContent.conversation ||
            messageContent.extendedTextMessage?.text ||
            messageContent.imageMessage?.caption ||
            messageContent.videoMessage?.caption ||
            '';

        if (!text) return;

        const trimmedText = text.trim();
        const lowerText = trimmedText.toLowerCase();

        // ------------------------------------------
        // FITUR /setgrub & /unsetupgrup
        // (Berjalan baik dari nomor bot sendiri, Admin Grup, maupun Owner)
        // ------------------------------------------
        if (lowerText === '/setgrub' || lowerText === '/unsetupgrup') {
            try {
                const metadata = await sock.groupMetadata(remoteJid);
                const senderJid = msg.key.participant || msg.participant || '';
                const senderNumber = senderJid.split('@')[0].split(':')[0];

                const isBotItself = msg.key.fromMe === true;
                const isOwner = OWNER_NUMBERS.includes(senderNumber);
                const isGroupAdmin = metadata.participants.some(p => {
                    const pNum = p.id.split('@')[0].split(':')[0];
                    return (p.id === senderJid || pNum === senderNumber) &&
                           (p.admin === 'admin' || p.admin === 'superadmin');
                });

                if (!isBotItself && !isGroupAdmin && !isOwner) {
                    await replySafe(remoteJid, {
                        text: '❌ Perintah ini hanya bisa digunakan oleh *Admin Grup* atau *Owner*.'
                    }, { quoted: msg });
                    return;
                }

                if (lowerText === '/setgrub') {
                    if (!ALLOWED_GROUPS.includes(remoteJid)) {
                        ALLOWED_GROUPS.push(remoteJid);
                        saveAllowedGroups(ALLOWED_GROUPS);
                        console.log('[DB] Grup berhasil ditambahkan:', remoteJid);
                        await replySafe(remoteJid, {
                            text: `✅ *Berhasil Set Grup!*\n\nGrup *${metadata.subject}* sekarang aktif untuk *Agen AI Frenzz*.\n\n• Member baru akan disambut otomatis.\n• Panggil AI dengan ketik: *Frenzz <pertanyaan>* (contoh: _Frenzz berapa 1 + 1?_)`
                        }, { quoted: msg });
                    } else {
                        await replySafe(remoteJid, {
                            text: `ℹ️ Grup *${metadata.subject}* sudah terdaftar sebelumnya.`
                        }, { quoted: msg });
                    }
                } else if (lowerText === '/unsetupgrup') {
                    if (ALLOWED_GROUPS.includes(remoteJid)) {
                        ALLOWED_GROUPS = ALLOWED_GROUPS.filter(id => id !== remoteJid);
                        saveAllowedGroups(ALLOWED_GROUPS);
                        console.log('[DB] Grup dihapus:', remoteJid);
                        await replySafe(remoteJid, {
                            text: `🗑️ *Grup Dinonaktifkan!*\nAgen AI Frenzz tidak akan aktif lagi di grup ini.`
                        }, { quoted: msg });
                    } else {
                        await replySafe(remoteJid, {
                            text: `ℹ️ Grup ini memang belum terdaftar.`
                        }, { quoted: msg });
                    }
                }
            } catch (err) {
                console.error('[SETGRUB ERROR]', err);
                await replySafe(remoteJid, {
                    text: '⚠️ Gagal memproses perintah: ' + err.message
                }, { quoted: msg });
            }
            return;
        }

        // ------------------------------------------
        // FILTER GRUP YANG SUDAH DI /setgrub
        // ------------------------------------------
        if (!ALLOWED_GROUPS.includes(remoteJid)) return;

        // ------------------------------------------
        // DETEKSI PANGGILAN NAMA "FRENZZ", MENTION, ATAU REPLY
        // ------------------------------------------
        const botJid = sock.user.id.split(':')[0] + '@s.whatsapp.net';
        const contextInfo = messageContent.extendedTextMessage?.contextInfo;
        const mentionedJids = contextInfo?.mentionedJid || [];
        const isMentioned = mentionedJids.includes(botJid);
        const isRepliedToBot = contextInfo?.participant === botJid && !msg.key.fromMe;

        const isCalledByName = /^frenzz\b/i.test(trimmedText);

        if (isCalledByName || isMentioned || isRepliedToBot) {
            let cleanPrompt = trimmedText
                .replace(/^frenzz[,:!\s]*/i, '')
                .replace(/@\d+/g, '')
                .trim();

            if (!cleanPrompt) {
                cleanPrompt = 'Halo Frenzz, ada yang bisa dibantu?';
            }

            const senderName = msg.key.fromMe ? 'Owner/Admin' : (msg.pushName || 'Member');
            const fullPrompt = `Member bernama "${senderName}" bertanya kepada kamu (Frenzz) di grup: "${cleanPrompt}"`;

            await sock.sendPresenceUpdate('composing', remoteJid);

            const replyText = await askGroq(fullPrompt);

            await replySafe(remoteJid, {
                text: replyText
            }, { quoted: msg });

            await sock.sendPresenceUpdate('paused', remoteJid);
        }
    });
}

startBot();
