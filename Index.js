const {
  Client, GatewayIntentBits, Partials, EmbedBuilder,
  PermissionsBitField, ActionRowBuilder, ButtonBuilder,
  ButtonStyle, ChannelType, Collection
} = require('discord.js');
require('dotenv').config();

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildBans,
    GatewayIntentBits.GuildPresences,
    GatewayIntentBits.GuildInvites,
  ],
  partials: [Partials.Message, Partials.Channel, Partials.GuildMember],
});

// ─── CONFIG ────────────────────────────────────────────────────────────────
const CONFIG = {
  LOG_CHANNEL_ID:     process.env.LOG_CHANNEL_ID,
  VERIFIED_ROLE_ID:   process.env.VERIFIED_ROLE_ID,
  UNVERIFIED_ROLE_ID: process.env.UNVERIFIED_ROLE_ID,
  VERIFY_CHANNEL_ID:  process.env.VERIFY_CHANNEL_ID,
  OWNER_ID:           process.env.OWNER_ID,
  RAID_THRESHOLD:     parseInt(process.env.RAID_THRESHOLD) || 10,
  RAID_WINDOW:        parseInt(process.env.RAID_WINDOW)    || 10000,
  NEW_ACCOUNT_DAYS:   parseInt(process.env.NEW_ACCOUNT_DAYS) || 7,
};

// ─── STATE ─────────────────────────────────────────────────────────────────
const recentJoins  = [];
const pendingVerif = new Set();
const cooldowns    = new Collection();
let raidLockdown   = false;
let raidTimer      = null;

// ─── UTILS ─────────────────────────────────────────────────────────────────
async function sendLog(guild, embed) {
  const ch = guild.channels.cache.get(CONFIG.LOG_CHANNEL_ID);
  if (ch) ch.send({ embeds: [embed] }).catch(() => {});
}

const isSuspiciousBot = (member) => {
  const age = (Date.now() - member.user.createdTimestamp) / 86400000;
  return member.user.bot && (!member.user.avatar || age < 1);
};

const isNewAccount = (member) => {
  const days = (Date.now() - member.user.createdTimestamp) / 86400000;
  return days < CONFIG.NEW_ACCOUNT_DAYS;
};

const isOwner = (id) => id === CONFIG.OWNER_ID;

const isAdmin = (member) =>
  member.permissions.has(PermissionsBitField.Flags.Administrator);

const fmt = (ts) => `<t:${Math.floor(ts / 1000)}:F>`;

const hasCooldown = (userId, cmd, ms = 5000) => {
  const key = `${userId}_${cmd}`;
  if (cooldowns.has(key)) return true;
  cooldowns.set(key, true);
  setTimeout(() => cooldowns.delete(key), ms);
  return false;
};

// ─── READY ─────────────────────────────────────────────────────────────────
client.once('ready', () => {
  console.log(`✅ ${client.user.tag} en ligne`);
  console.log(`📡 ${client.guilds.cache.size} serveur(s)`);
  updatePresence();
});

function updatePresence() {
  client.user.setPresence({
    status: 'online',
    activities: [{ name: `🔒 ${client.guilds.cache.size} serveur(s) protégé(s)`, type: 3 }],
  });
}

// ─── GUILD JOIN / LEAVE ────────────────────────────────────────────────────
client.on('guildCreate', (guild) => { console.log(`➕ ${guild.name}`); updatePresence(); });
client.on('guildDelete', (guild) => { console.log(`➖ ${guild.name}`); updatePresence(); });

// ─── MEMBER JOIN ───────────────────────────────────────────────────────────
client.on('guildMemberAdd', async (member) => {
  const now = Date.now();

  // 1. Auto-ban bots suspects
  if (isSuspiciousBot(member)) {
    await member.ban({ reason: '🤖 Bot suspect (pas d\'avatar / compte < 24h)' }).catch(() => {});
    sendLog(member.guild, new EmbedBuilder()
      .setColor(0xFF0000)
      .setTitle('🚫 Bot suspect banni')
      .setThumbnail(member.user.displayAvatarURL())
      .addFields(
        { name: 'Tag',  value: member.user.tag, inline: true },
        { name: 'ID',   value: member.id,       inline: true },
        { name: 'Créé', value: fmt(member.user.createdTimestamp) },
      )
      .setTimestamp()
    );
    return;
  }

  // 2. Anti-raid
  recentJoins.push(now);
  while (recentJoins.length && now - recentJoins[0] > CONFIG.RAID_WINDOW) recentJoins.shift();

  if (recentJoins.length >= CONFIG.RAID_THRESHOLD && !raidLockdown) {
    raidLockdown = true;
    if (raidTimer) clearTimeout(raidTimer);

    sendLog(member.guild, new EmbedBuilder()
      .setColor(0xFF4400)
      .setTitle('🚨 RAID DÉTECTÉ — LOCKDOWN')
      .setDescription(`**${recentJoins.length} membres** ont rejoint en ${CONFIG.RAID_WINDOW / 1000}s.\nLockdown actif pendant **5 minutes**.`)
      .setTimestamp()
    );

    raidTimer = setTimeout(() => {
      raidLockdown = false;
      sendLog(member.guild, new EmbedBuilder()
        .setColor(0x00FF88)
        .setTitle('✅ Lockdown levé')
        .setDescription('Le serveur est de nouveau accessible.')
        .setTimestamp()
      );
    }, 5 * 60 * 1000);
  }

  if (raidLockdown) {
    await member.kick('🔒 Lockdown anti-raid actif').catch(() => {});
    return;
  }

  // 3. Vérification
  try {
    if (CONFIG.UNVERIFIED_ROLE_ID) await member.roles.add(CONFIG.UNVERIFIED_ROLE_ID).catch(() => {});

    const verifChannel = member.guild.channels.cache.get(CONFIG.VERIFY_CHANNEL_ID);
    if (verifChannel) {
      const warn = isNewAccount(member) ? '\n⚠️ **Compte récent** (moins de 7 jours)' : '';
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`verify_${member.id}`)
          .setLabel('✅ Je ne suis pas un robot')
          .setStyle(ButtonStyle.Success)
      );
      await verifChannel.send({
        content: `👋 Bienvenue ${member} ! Clique pour accéder au serveur.${warn}`,
        components: [row],
      });
      pendingVerif.add(member.id);
    }

    // 4. Log join
    sendLog(member.guild, new EmbedBuilder()
      .setColor(isNewAccount(member) ? 0xFFAA00 : 0x00AAFF)
      .setTitle('📥 Nouveau membre')
      .setThumbnail(member.user.displayAvatarURL({ dynamic: true }))
      .addFields(
        { name: 'Tag',           value: member.user.tag, inline: true },
        { name: 'ID',            value: member.id,       inline: true },
        { name: 'Compte créé',   value: fmt(member.user.createdTimestamp) },
        { name: 'Compte récent', value: isNewAccount(member) ? '⚠️ Oui' : '✅ Non', inline: true },
        { name: 'Bot',           value: member.user.bot ? '🤖 Oui' : '👤 Non', inline: true },
        { name: 'Membres',       value: `${member.guild.memberCount}`, inline: true },
      )
      .setTimestamp()
    );
  } catch (err) {
    console.error('guildMemberAdd error:', err);
  }
});

// ─── MEMBER LEAVE ──────────────────────────────────────────────────────────
client.on('guildMemberRemove', (member) => {
  pendingVerif.delete(member.id);
  sendLog(member.guild, new EmbedBuilder()
    .setColor(0xFF6666)
    .setTitle('📤 Membre parti')
    .setThumbnail(member.user.displayAvatarURL({ dynamic: true }))
    .addFields(
      { name: 'Tag',   value: member.user.tag, inline: true },
      { name: 'ID',    value: member.id,       inline: true },
      { name: 'Rôles', value: member.roles.cache.filter(r => r.id !== member.guild.id).map(r => r.name).join(', ') || 'Aucun' },
      { name: 'Membres restants', value: `${member.guild.memberCount}`, inline: true },
    )
    .setTimestamp()
  );
});

// ─── BAN / UNBAN ───────────────────────────────────────────────────────────
client.on('guildBanAdd', async (ban) => {
  const audit = await ban.guild.fetchAuditLogs({ type: 22, limit: 1 }).catch(() => null);
  const entry = audit?.entries.first();
  sendLog(ban.guild, new EmbedBuilder()
    .setColor(0xCC0000)
    .setTitle('🔨 Membre banni')
    .addFields(
      { name: 'Tag',       value: ban.user.tag,                        inline: true },
      { name: 'ID',        value: ban.user.id,                         inline: true },
      { name: 'Raison',    value: ban.reason || entry?.reason || 'Aucune' },
      { name: 'Banni par', value: entry?.executor?.tag || 'Inconnu',   inline: true },
    )
    .setTimestamp()
  );
});

client.on('guildBanRemove', (ban) => {
  sendLog(ban.guild, new EmbedBuilder()
    .setColor(0x00CC66)
    .setTitle('✅ Membre débanni')
    .addFields(
      { name: 'Tag', value: ban.user.tag, inline: true },
      { name: 'ID',  value: ban.user.id,  inline: true },
    )
    .setTimestamp()
  );
});

// ─── BOUTON VÉRIFICATION ───────────────────────────────────────────────────
client.on('interactionCreate', async (interaction) => {
  if (!interaction.isButton()) return;
  const [action, userId] = interaction.customId.split('_');
  if (action !== 'verify') return;

  if (interaction.user.id !== userId)
    return interaction.reply({ content: '❌ Ce bouton n\'est pas pour toi.', ephemeral: true });

  const member = interaction.guild.members.cache.get(userId);
  if (!member)
    return interaction.reply({ content: '❌ Membre introuvable.', ephemeral: true });

  try {
    if (CONFIG.VERIFIED_ROLE_ID)   await member.roles.add(CONFIG.VERIFIED_ROLE_ID);
    if (CONFIG.UNVERIFIED_ROLE_ID) await member.roles.remove(CONFIG.UNVERIFIED_ROLE_ID);
    pendingVerif.delete(userId);

    await interaction.reply({ content: `✅ Vérifié ! Bienvenue ${member} !` });
    sendLog(interaction.guild, new EmbedBuilder()
      .setColor(0x00FF88)
      .setTitle('✅ Membre vérifié')
      .addFields(
        { name: 'Tag', value: member.user.tag, inline: true },
        { name: 'ID',  value: member.id,       inline: true },
      )
      .setTimestamp()
    );
  } catch (err) {
    interaction.reply({ content: '❌ Erreur lors de la vérification.', ephemeral: true });
  }
});

// ─── COMMANDES ─────────────────────────────────────────────────────────────
client.on('messageCreate', async (message) => {
  if (!message.content.startsWith('!') || message.author.bot) return;

  const args = message.content.slice(1).trim().split(/ +/);
  const cmd  = args.shift().toLowerCase();

  const adminCmds = ['lockdown', 'status', 'kick', 'ban', 'clear'];
  const ownerCmds = ['createserver', 'listservers', 'leaveserver'];

  if (adminCmds.includes(cmd) && !isAdmin(message.member))
    return message.reply('❌ Tu n\'as pas la permission.');

  if (ownerCmds.includes(cmd) && !isOwner(message.author.id))
    return message.reply('❌ Commande réservée au propriétaire du bot.');

  // !lockdown
  if (cmd === 'lockdown') {
    if (args[0] === 'on')  { raidLockdown = true;  message.reply('🔒 Lockdown activé.'); }
    else if (args[0] === 'off') { raidLockdown = false; message.reply('🔓 Lockdown désactivé.'); }
    else message.reply('Usage : `!lockdown on` ou `!lockdown off`');
    return;
  }

  // !status
  if (cmd === 'status') {
    message.reply({ embeds: [new EmbedBuilder()
      .setColor(0x5865F2)
      .setTitle('🔒 Status du Bot')
      .addFields(
        { name: '🛡️ Lockdown',       value: raidLockdown ? '🔴 ACTIF' : '🟢 Inactif', inline: true },
        { name: '⏳ En vérification', value: `${pendingVerif.size} membre(s)`,          inline: true },
        { name: '📊 Joins récents',   value: `${recentJoins.length}`,                   inline: true },
        { name: '⚙️ Seuil raid',      value: `${CONFIG.RAID_THRESHOLD} / ${CONFIG.RAID_WINDOW / 1000}s`, inline: true },
        { name: '🌐 Serveurs',        value: `${client.guilds.cache.size}`,              inline: true },
      )
      .setTimestamp()
    ]});
    return;
  }

  // !kick
  if (cmd === 'kick') {
    const target = message.mentions.members.first();
    if (!target) return message.reply('Usage : `!kick @user [raison]`');
    const reason = args.slice(1).join(' ') || 'Aucune raison';
    await target.kick(reason).catch(() => {});
    message.reply(`✅ **${target.user.tag}** kické. Raison : ${reason}`);
    return;
  }

  // !ban
  if (cmd === 'ban') {
    const target = message.mentions.members.first();
    if (!target) return message.reply('Usage : `!ban @user [raison]`');
    const reason = args.slice(1).join(' ') || 'Aucune raison';
    await target.ban({ reason }).catch(() => {});
    message.reply(`✅ **${target.user.tag}** banni. Raison : ${reason}`);
    return;
  }

  // !clear
  if (cmd === 'clear') {
    const amount = parseInt(args[0]) || 10;
    if (amount < 1 || amount > 100) return message.reply('Entre 1 et 100 messages.');
    const deleted = await message.channel.bulkDelete(amount + 1, true).catch(() => null);
    const rep = await message.channel.send(`🗑️ **${deleted ? deleted.size - 1 : '?'} messages** supprimés.`);
    setTimeout(() => rep.delete().catch(() => {}), 3000);
    return;
  }

  // !createserver
  if (cmd === 'createserver') {
    if (hasCooldown(message.author.id, 'createserver', 30000))
      return message.reply('⏳ Attends 30 secondes.');

    const serverName = args.join(' ') || `Serveur de ${message.author.username}`;

    try {
      const guild = await client.guilds.create({
        name: serverName,
        defaultMessageNotifications: 1,
        explicitContentFilter: 2,
        channels: [
          { name: 'général',        type: ChannelType.GuildText,  position: 0 },
          { name: 'règles',         type: ChannelType.GuildText,  position: 1 },
          { name: 'annonces',       type: ChannelType.GuildText,  position: 2 },
          { name: 'logs-securite',  type: ChannelType.GuildText,  position: 3 },
          { name: 'vocal',          type: ChannelType.GuildVoice, position: 4 },
        ],
        verificationLevel: 2,
      });

      const firstChannel = guild.channels.cache.find(c => c.type === ChannelType.GuildText);
      const invite = firstChannel ? await firstChannel.createInvite({ maxAge: 0, maxUses: 0 }) : null;

      message.reply({ embeds: [new EmbedBuilder()
        .setColor(0x00FF88)
        .setTitle('🎉 Serveur créé !')
        .addFields(
          { name: '📛 Nom',        value: guild.name, inline: true },
          { name: '🆔 ID',         value: guild.id,   inline: true },
          { name: '🔗 Invitation', value: invite ? invite.url : 'Non générée' },
        )
        .setFooter({ text: '⚠️ Fonctionne uniquement si le bot est dans moins de 10 serveurs.' })
        .setTimestamp()
      ]});
      updatePresence();
    } catch (err) {
      message.reply(`❌ Erreur : ${err.message}`);
    }
    return;
  }

  // !listservers
  if (cmd === 'listservers') {
    const list = client.guilds.cache.map(g => `• **${g.name}** (${g.id}) — ${g.memberCount} membres`);
    message.reply({ embeds: [new EmbedBuilder()
      .setColor(0x5865F2)
      .setTitle(`🌐 Serveurs (${list.length}/10)`)
      .setDescription(list.join('\n') || 'Aucun.')
      .setTimestamp()
    ]});
    return;
  }

  // !leaveserver
  if (cmd === 'leaveserver') {
    const target = client.guilds.cache.get(args[0]);
    if (!target) return message.reply('❌ Serveur introuvable. Usage : `!leaveserver <id>`');
    const name = target.name;
    await target.leave().catch(() => {});
    message.reply(`✅ Quitté **${name}**.`);
    updatePresence();
    return;
  }

  // !help
  if (cmd === 'help') {
    message.reply({ embeds: [new EmbedBuilder()
      .setColor(0x5865F2)
      .setTitle('📋 Commandes')
      .addFields(
        { name: '🛡️ Admin', value: '`!lockdown on/off` `!status` `!kick` `!ban` `!clear`' },
        { name: '🌐 Owner', value: '`!createserver` `!listservers` `!leaveserver`' },
      )
      .setFooter({ text: 'Bot Sécurité — Zhaelor' })
      .setTimestamp()
    ]});
  }
});

// ─── LOGIN ─────────────────────────────────────────────────────────────────
client.login(process.env.DISCORD_TOKEN);
      
