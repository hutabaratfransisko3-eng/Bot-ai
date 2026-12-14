# Gunakan Node.js versi 20 slim (ringan & hemat RAM di Railway)
FROM node:20-slim

# Install git & ca-certificates (dibutuhkan Baileys saat mengunduh dependency dari GitHub)
RUN apt-get update && apt-get install -y \
    git \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Set direktori kerja di dalam container
WORKDIR /app

# Salin package.json dan package-lock.json (jika ada) terlebih dahulu agar build cache optimal
COPY package*.json ./

# Install dependencies produksi
RUN npm install --omit=dev

# Salin seluruh sisa kode proyek
COPY . .

# Buat folder penyimpanan sesi & database grup untuk Railway Volume
RUN mkdir -p /app/auth_info

# Expose port default
EXPOSE 3000

# Jalankan bot
CMD ["npm", "start"]
