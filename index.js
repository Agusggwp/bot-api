import { Client, GatewayIntentBits, EmbedBuilder, Partials, REST, Routes, SlashCommandBuilder } from 'discord.js';
import fetch from 'node-fetch';
import fs from 'fs';
import dotenv from 'dotenv';
import express from 'express';
import cors from 'cors'; // Tambahkan impor cors

dotenv.config();

const TOKEN = process.env.DISCORD_TOKEN;
const CLIENT_ID = process.env.CLIENT_ID;
const CHANNEL_ID = process.env.CHANNEL_ID;

const RAW_CONFIG = process.env.WEBSITES.split(',').map(entry => {
  const [url, interval = 60, notify = 'offline'] = entry.split('|');
  return { url: url.trim(), interval: parseInt(interval) * 1000, notify };
});

const websiteStatus = {};
const previousStatus = {};
const websiteStats = {};
const embedMessages = {};

// ========== BOT UPTIME ==========
const BOT_START = Date.now();

function formatShortUptime(ms) {
  const sec = Math.floor(ms / 1000) % 60;
  const min = Math.floor(ms / (1000 * 60)) % 60;
  const hrs = Math.floor(ms / (1000 * 60 * 60)) % 24;
  const days = Math.floor(ms / (1000 * 60 * 60 * 24));
  if (days > 0) return `${days}d ${hrs}h`;
  if (hrs > 0) return `${hrs}h ${min}m`;
  if (min > 0) return `${min}m ${sec}s`;
  return `${sec}s`;
}
// ================================

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
  partials: [Partials.Channel],
});

function logStatusChange(url, status) {
  const logEntry = `${new Date().toISOString()} - ${url} => ${status}\n`;
  fs.appendFileSync('monitor-log.txt', logEntry);
}

async function checkWebsite(site) {
  const { url, notify } = site;
  const startTime = Date.now();
  let currentStatus = 'Offline';
  let responseTime = null;
  let error = null;

  if (!websiteStats[url]) websiteStats[url] = { success: 0, fail: 0 };

  try {
    const response = await fetch(url, { method: 'GET', timeout: 5000 });
    responseTime = Date.now() - startTime;

    if (response.ok) {
      currentStatus = 'Online';
      websiteStats[url].success++;
    } else {
      error = `Status Code: ${response.status}`;
      websiteStats[url].fail++;
    }
  } catch (err) {
    error = err.message;
    websiteStats[url].fail++;
  }

  if (previousStatus[url] && previousStatus[url] !== currentStatus) {
    const channel = await client.channels.fetch(CHANNEL_ID);
    const emoji = currentStatus === 'Online' ? '🟢' : '🔴';

    if (notify === 'all' || (notify === 'offline' && currentStatus === 'Offline')) {
      await channel.send(`⚠️ Status berubah untuk **${url}**: ${emoji} **${currentStatus}**`);
    }

    logStatusChange(url, currentStatus);
  }

  previousStatus[url] = currentStatus;
  websiteStatus[url] = {
    status: currentStatus,
    responseTime,
    error,
    stats: websiteStats[url]
  };
}

async function updateEmbed(site) {
  const url = site.url;
  const channel = await client.channels.fetch(CHANNEL_ID);
  const statusObj = websiteStatus[url] || { status: 'Unknown', responseTime: null };
  const embed = new EmbedBuilder()
    .setTitle(`🌐 Monitoring: ${url}`)
    .setColor(statusObj.status === 'Online' ? 0x00ff00 : 0xff0000)
    .addFields(
      { name: 'STATUS', value: statusObj.status === 'Online' ? '🟢 Online' : '🔴 Offline', inline: true },
      { name: '⚡ RESPONSE TIME', value: statusObj.responseTime ? `${statusObj.responseTime} ms` : 'N/A', inline: true },
      { name: '📈 UPTIME', value: `✅ ${statusObj.stats?.success || 0} | ❌ ${statusObj.stats?.fail || 0}`, inline: true },
      { name: '📡 URL', value: `[Visit](${url})` }
    )
    .setTimestamp()
    .setFooter({ text: 'ArtDevata Monitoring' });

  if (statusObj.error) {
    embed.addFields({ name: '❌ ERROR', value: statusObj.error });
  }

  if (embedMessages[url]) {
    try {
      const msg = await channel.messages.fetch(embedMessages[url]);
      await msg.edit({ embeds: [embed] });
    } catch {
      const newMsg = await channel.send({ embeds: [embed] });
      embedMessages[url] = newMsg.id;
    }
  } else {
    const newMsg = await channel.send({ embeds: [embed] });
    embedMessages[url] = newMsg.id;
  }
}

async function registerCommands() {
  const commands = [
    new SlashCommandBuilder().setName('status').setDescription('Tampilkan status semua website'),
    new SlashCommandBuilder().setName('uptime').setDescription('Tampilkan statistik uptime website'),
  ].map(cmd => cmd.toJSON());

  const rest = new REST({ version: '10' }).setToken(TOKEN);
  await rest.put(Routes.applicationCommands(CLIENT_ID), { body: commands });
  console.log('✅ Slash commands registered');
}

client.on('interactionCreate', async interaction => {
  if (!interaction.isChatInputCommand()) return;

  if (interaction.commandName === 'status') {
    let msg = `📡 **Status Website**:\n`;
    for (const site of RAW_CONFIG) {
      const status = websiteStatus[site.url]?.status || 'Unknown';
      const emoji = status === 'Online' ? '🟢' : status === 'Offline' ? '🔴' : '❔';
      msg += `${emoji} ${site.url} - ${status}\n`;
    }
    await interaction.reply({ content: msg, ephemeral: true });
  }

  if (interaction.commandName === 'uptime') {
    let msg = `📈 **Uptime Statistik**:\n`;
    for (const site of RAW_CONFIG) {
      const stats = websiteStats[site.url] || { success: 0, fail: 0 };
      msg += `🔹 ${site.url}\n✅ ${stats.success} kali berhasil\n❌ ${stats.fail} gagal\n\n`;
    }
    await interaction.reply({ content: msg, ephemeral: true });
  }
});

async function startMonitoring() {
  for (const site of RAW_CONFIG) {
    const intervalFn = async () => {
      await checkWebsite(site);
      await updateEmbed(site);

      // 🔹 Update RA bot presence dengan jumlah website + uptime bot
      const uptimeText = formatShortUptime(Date.now() - BOT_START);

      client.user.setPresence({
        activities: [
          { name: `🖥️ ${RAW_CONFIG.length} website | ⏱️ ${uptimeText}`, type: 0 }
        ],
        status: 'online',
      });
    };
    intervalFn();
    setInterval(intervalFn, site.interval);
  }
}

client.once('ready', async () => {
  console.log(`🤖 Bot aktif sebagai ${client.user.tag}`);
  await registerCommands();
  const channel = await client.channels.fetch(CHANNEL_ID);
  await channel.send(`✅ Monitoring dimulai untuk ${RAW_CONFIG.length} website...`);
  await startMonitoring();
});

client.login(TOKEN);

// ============================================
// 🌐 EXPRESS WEB SERVER
// ============================================
const app = express();
const PORT = process.env.PORT || 3000;

// Tambahkan middleware CORS
app.use(cors()); // Mengizinkan semua asal (bisa dispesifikkan dengan { origin: 'http://localhost:8080' } jika diperlukan)

app.get('/', (req, res) => {
  res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0"/>
  <title>Website Monitoring Dashboard</title>
  <script src="https://cdn.tailwindcss.com"></script>
  <style>
    .hidden { display: none; }
  </style>
</head>
<body class="bg-gray-100 text-gray-800 font-sans transition duration-300" id="body">

  <div class="max-w-5xl mx-auto p-6">
    <div class="flex justify-between items-center">
      <h1 class="text-3xl font-bold mb-4 text-blue-600">🌐 Website Monitoring Dashboard</h1>
    </div>

    <!-- Filters & Search -->
    <div class="mb-4 flex flex-col md:flex-row gap-2 justify-between items-center">
      <div>
        <button onclick="filterSites('all')" class="filter-btn px-3 py-1 bg-blue-100 rounded">All</button>
        <button onclick="filterSites('Online')" class="filter-btn px-3 py-1 bg-green-100 rounded">Online</button>
        <button onclick="filterSites('Offline')" class="filter-btn px-3 py-1 bg-red-100 rounded">Offline</button>
      </div>
      <input id="searchBox" oninput="filterSites()" placeholder="🔍 Cari website..." class="px-3 py-2 border rounded w-full md:w-64"/>
    </div>

    <!-- Statistics -->
    <div class="mb-6 grid grid-cols-1 sm:grid-cols-4 gap-4 text-center">
      <div class="p-4 bg-white rounded shadow border-l-4 border-blue-500">
        <h2 class="text-xl font-semibold">Total Website</h2>
        <p class="text-2xl">${RAW_CONFIG.length}</p>
      </div>
      <div class="p-4 bg-white rounded shadow border-l-4 border-green-500">
        <h2 class="text-xl font-semibold">Online</h2>
        <p class="text-2xl">${RAW_CONFIG.filter(site => websiteStatus[site.url]?.status === 'Online').length}</p>
      </div>
      <div class="p-4 bg-white rounded shadow border-l-4 border-red-500">
        <h2 class="text-xl font-semibold">Offline</h2>
        <p class="text-2xl">${RAW_CONFIG.filter(site => websiteStatus[site.url]?.status === 'Offline').length}</p>
      </div>
      <div class="p-4 bg-white rounded shadow border-l-4 border-purple-500">
        <h2 class="text-xl font-semibold">Bot Uptime</h2>
        <p class="text-lg" id="botUptime">${formatShortUptime(Date.now() - BOT_START)}</p>
      </div>
    </div>

    <!-- Website Cards -->
    <div class="grid gap-6" id="websiteCards">
      ${RAW_CONFIG.map(site => {
        const status = websiteStatus[site.url]?.status || 'Unknown';
        const emoji = status === 'Online' ? '🟢' : status === 'Offline' ? '🔴' : '❔';
        const time = websiteStatus[site.url]?.responseTime ?? 'N/A';
        const success = websiteStats[site.url]?.success ?? 0;
        const fail = websiteStats[site.url]?.fail ?? 0;
        const color = status === 'Online' ? 'bg-green-100 border-green-400' :
                      status === 'Offline' ? 'bg-red-100 border-red-400' : 'bg-gray-100 border-gray-400';

        return `
        <div class="site-card border-l-4 ${color} p-4 rounded shadow bg-white" data-status="${status}" data-url="${site.url.toLowerCase()}">
          <div class="flex justify-between items-center mb-2">
            <h2 class="text-xl font-semibold">
              ${emoji} <a href="${site.url}" class="text-blue-600 hover:underline" target="_blank">${site.url}</a>
            </h2>
            <span class="text-sm px-2 py-1 rounded-full ${status === 'Online' ? 'bg-green-200 text-green-800' : 'bg-red-200 text-red-800'}">
              ${status}
            </span>
          </div>
          <div class="text-sm grid grid-cols-1 sm:grid-cols-3 gap-2">
            <div>⚡ <strong>Response:</strong> ${time} ms</div>
            <div>📈 <strong>Uptime:</strong> ✅ ${success} | ❌ ${fail}</div>
            <div>📡 <strong>Interval:</strong> ${site.interval / 1000}s</div>
          </div>
        </div>
        `;
      }).join('')}
    </div>

    <footer class="text-center text-xs mt-10 text-gray-500">
      Powered by <strong>ArtDevata Monitoring</strong> • ${new Date().toLocaleString()}
    </footer>
  </div>

  <!-- JavaScript -->
  <script>
    function filterSites(status = null) {
      const search = document.getElementById('searchBox').value.toLowerCase();
      document.querySelectorAll('.site-card').forEach(card => {
        const cardStatus = card.getAttribute('data-status');
        const cardURL = card.getAttribute('data-url');
        const matchesStatus = !status || status === 'all' || cardStatus === status;
        const matchesSearch = !search || cardURL.includes(search);
        card.style.display = matchesStatus && matchesSearch ? '' : 'none';
      });
    }

    setInterval(() => {
      const uptimeEl = document.getElementById('botUptime');
      if (uptimeEl) {
        const start = ${BOT_START};
        const now = Date.now();
        const diff = now - start;
        const sec = Math.floor(diff / 1000) % 60;
        const min = Math.floor(diff / (1000 * 60)) % 60;
        const hrs = Math.floor(diff / (1000 * 60 * 60)) % 24;
        const days = Math.floor(diff / (1000 * 60 * 60 * 24));
        uptimeEl.textContent = days > 0 ? days+"d "+hrs+"h" : hrs > 0 ? hrs+"h "+min+"m" : min > 0 ? min+"m "+sec+"s" : sec+"s";
      }
    }, 1000);
  </script>

</body>
</html>`);
});

app.get('/api/status', (req, res) => {
  res.json({ status: websiteStatus, stats: websiteStats });
});

app.listen(PORT, () => {
  console.log(`🌍 Web monitoring aktif di http://localhost:${PORT}`);
});