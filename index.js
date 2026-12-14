const {
    default: makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    fetchLatestBaileysVersion
} = require('@whiskeysockets/baileys');
const pino = require('pino');
const qrcode = require('qrcode-terminal');
const http = require('http');
const fs = require('fs');
const path = require('path');
const Groq = require('groq-sdk');

// ==========================================
// KONFIGURASI UTAMA (RAILWAY ENV)
// ==========================================
const GROQ_API_KEY = process.env.GROQ_API_KEY || 'ISI_API_KEY_GROQ_DISINI';
// Opsional: Nomor WA Owner (format 628xxx) dipisah koma agar bisa /setgrub walau bukan admin grup
const OWNER_NUMBERS = (process.env.OWNER_NUMBERS || '')
    .split(',')
    .map(num => num.trim())
    .filter(Boolean);

// Path penyimpanan sesi & database grup (gunakan Railway Volume '/app/auth_info')
const AUTH_FOLDER = process.env.AUTH_FOLDER || './auth_info';
const GROUPS_DB_FILE = path.join(AUTH_FOLDER, 'allowed_groups.json');

if (!fs.existsSync(AUTH_FOLDER)) {
    fs.mkdirSync(AUTH_FOLDER, { recursive: true });
}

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
        const chatCompletion = await groq.chat.completions.create({
            messages: [
                { role: 'system', content: SYSTEM_INSTRUCTION },
                { role: 'user', content: prompt }
            ],
            // Menggunakan Llama 3.3 70B di Groq (gratis, cepat, pintar bahasa Indonesia)
            model: 'llama-3.3-70b-versatile',
            temperature: 0.7,
            max_tokens: 512,
        });

        return chatCompletion.choices[0]?.message?.content || 'Waduh bre, otak AI lagi kosong nih. Coba tanya lagi ya!';
    } catch (error) {
        console.error('Error Groq AI:', error);
        return 'Waduh bre, sistem Frenzz lagi agak ngelag nih. Coba panggil lagi bentar ya atau langsung tag Admin Frenzz Store!';
    }
}

// ==========================================
// SERVER HTTP SEDERHANA (WAJIB UNTUK RAILWAY)
// ==========================================
const PORT = process.env.PORT || 3000;
http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('Agen AI Frenzz (Groq Powered) Aktif & Berjalan!\n');
}).listen(PORT, () => {
    console.log(`[SERVER] Health check berjalan di port ${PORT}`);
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

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', (update) => {
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
            console.log('\n==================================================');
            console.log('SCAN QR CODE DI BAWAH INI DENGAN WHATSAPP BOT:');
            console.log('==================================================\n');
            qrcode.generate(qr, { small: true });
        }

        if (connection === 'close') {
            const shouldReconnect = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
            console.log('[KONEKSI] Terputus. Reconnect:', shouldReconnect);
            if (shouldReconnect) {
                setTimeout(startBot, 3000);
            } else {
                console.log('[KONEKSI] Sesi logout. Hapus folder auth_info dan scan ulang.');
            }
        } else if (connection === 'open') {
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

                    await sock.sendMessage(groupId, {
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
        if (!msg.message || msg.key.fromMe) return;

        const remoteJid = msg.key.remoteJid;
        const isGroup = remoteJid.endsWith('@g.us');

        if (!isGroup) return;

        const text =
            msg.message.conversation ||
            msg.message.extendedTextMessage?.text ||
            msg.message.imageMessage?.caption ||
            msg.message.videoMessage?.caption ||
            '';

        if (!text) return;

        const senderJid = msg.key.participant || msg.participant;
        const senderNumber = senderJid ? senderJid.split('@')[0] : '';
        const trimmedText = text.trim();
        const lowerText = trimmedText.toLowerCase();

        // ------------------------------------------
        // FITUR /setgrub & /unsetupgrup (KHUSUS ADMIN GRUP / OWNER)
        // ------------------------------------------
        if (lowerText === '/setgrub' || lowerText === '/unsetupgrup') {
            try {
                const metadata = await sock.groupMetadata(remoteJid);
                const participantData = metadata.participants.find(p => p.id === senderJid);
                const isGroupAdmin = participantData?.admin === 'admin' || participantData?.admin === 'superadmin';
                const isOwner = OWNER_NUMBERS.includes(senderNumber);

                if (!isGroupAdmin && !isOwner) {
                    await sock.sendMessage(remoteJid, {
                        text: '❌ Perintah ini hanya bisa digunakan oleh *Admin Grup* atau *Owner*.'
                    }, { quoted: msg });
                    return;
                }

                if (lowerText === '/setgrub') {
                    if (!ALLOWED_GROUPS.includes(remoteJid)) {
                        ALLOWED_GROUPS.push(remoteJid);
                        saveAllowedGroups(ALLOWED_GROUPS);
                        await sock.sendMessage(remoteJid, {
                            text: `✅ *Berhasil Set Grup!*\n\nGrup *${metadata.subject}* sekarang aktif untuk *Agen AI Frenzz*.\n\n• Member baru akan disambut otomatis.\n• Panggil AI dengan ketik: *Frenzz <pertanyaan>* (contoh: _Frenzz berapa 1 + 1?_)`
                        }, { quoted: msg });
                    } else {
                        await sock.sendMessage(remoteJid, {
                            text: `ℹ️ Grup *${metadata.subject}* sudah terdaftar sebelumnya.`
                        }, { quoted: msg });
                    }
                } else if (lowerText === '/unsetupgrup') {
                    if (ALLOWED_GROUPS.includes(remoteJid)) {
                        ALLOWED_GROUPS = ALLOWED_GROUPS.filter(id => id !== remoteJid);
                        saveAllowedGroups(ALLOWED_GROUPS);
                        await sock.sendMessage(remoteJid, {
                            text: `🗑️ *Grup Dinonaktifkan!*\nAgen AI Frenzz tidak akan aktif lagi di grup ini.`
                        }, { quoted: msg });
                    } else {
                        await sock.sendMessage(remoteJid, {
                            text: `ℹ️ Grup ini memang belum terdaftar.`
                        }, { quoted: msg });
                    }
                }
            } catch (err) {
                console.error('[SETGRUB ERROR]', err);
                await sock.sendMessage(remoteJid, {
                    text: '⚠️ Gagal memproses perintah. Pastikan bot memiliki akses membaca info grup.'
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
        const contextInfo = msg.message.extendedTextMessage?.contextInfo;
        const mentionedJids = contextInfo?.mentionedJid || [];
        const isMentioned = mentionedJids.includes(botJid);
        const isRepliedToBot = contextInfo?.participant === botJid;

        // Deteksi jika pesan diawali dengan "Frenzz" (contoh: "Frenzz berapa 1 + 1?")
        const isCalledByName = /^frenzz\b/i.test(trimmedText);

        if (isCalledByName || isMentioned || isRepliedToBot) {
            let cleanPrompt = trimmedText
                .replace(/^frenzz[,:!\s]*/i, '')
                .replace(/@\d+/g, '')
                .trim();

            if (!cleanPrompt) {
                cleanPrompt = 'Halo Frenzz, ada yang bisa dibantu?';
            }

            const senderName = msg.pushName || 'Member';
            const fullPrompt = `Member bernama "${senderName}" bertanya kepada kamu (Frenzz) di grup: "${cleanPrompt}"`;

            await sock.sendPresenceUpdate('composing', remoteJid);

            const replyText = await askGroq(fullPrompt);

            await sock.sendMessage(remoteJid, {
                text: replyText
            }, { quoted: msg });

            await sock.sendPresenceUpdate('paused', remoteJid);
        }
    });
}

startBot();
