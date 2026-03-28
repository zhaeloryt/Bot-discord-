const {
  Client, GatewayIntentBits, Partials, EmbedBuilder,
  PermissionsBitField, ActionRowBuilder, ButtonBuilder,
  ButtonStyle, ChannelType, SlashCommandBuilder, REST,
  Routes, Collection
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
  OWNER_ID:           process.env.OWNER_ID,           // Ton ID Discord (pour !createserver)
  RAID_THRESHOLD:     parseInt(process.env.RAID_THRESHOLD) || 10,
  RAID_WINDOW:        parseInt(process.env.RAID_WINDOW)    || 10000,
  NEW_ACCOUNT_DAYS:   parseInt(process.env.NEW_ACCOUNT_DAYS) || 7,
};

// ─── STATE ─────────────────────────────────────────────────────────────────
const recentJoins   = [];
const pendingVerif  = new Set();
const cooldowns     = new Collection();
let raidLockdown    = false;
let raidTimer       = null;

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
  console.log(`✅  ${client.user.tag} en ligne`);
  console.log(`📡  ${client.guilds.cache.size} serveur(s)`);
  updatePresence();
});

function updatePresence() {
  client.user.setPresence({
    status: 'online',
    activities: [{
      name: `🔒 ${client.guilds.cache.size} serveur(s) protégé(s)`,
      type: 3,
    }],
  });
}

// ─── GUILD JOIN/LEAVE ──────────────────────────────────────────────────────
client.on('guildCreate', (guild) => {
  console.log(`➕ Rejoint : ${guild.name}`);
  updatePresence();
});

client.on('guildDelete', (guild) => {
  console.log(`➖ Quitté : ${guild.name}`);
  updatePresence();
});

// ─── MEMBER JOIN ───────────────────────────────────────────────────────────
client.on('guildMemberAdd', async (member) => {
  const now = Date.now();

  // 1. AUTO-BAN BOTS SUSPECTS
  if (isSuspiciousBot(member)) {
    await member.ban({ reason: '🤖 Bot suspect (pas d\'avatar / compte < 24h)' }).catch(() => {});
    sendLog(member.guild, new EmbedBuilder()
      .setColor(0xFF0000)
      .setTitle('🚫 Bot suspect banni')
      .setThumbnail(member.user.displayAvatarURL())
      .addFields(
        { name: 'Tag',    value: member.user.tag, inline: true },
        { name: 'ID',     value: member.id,       inline: true },
        { name: 'Créé',   value: fmt(member.user.createdTimestamp) },
      )
      .setTimestamp()
    );
    return;
  }

  // 2. ANTI-RAID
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

  // 3. VÉRIFICATION
  try {
    if (CONFIG.UNVERIFIED_ROLE_ID) await member.roles.add(CONFIG.UNVERIFIED_ROLE_ID).catch(() => {});

    const verifChannel = member.guild.channels.cache.get(CONFIG.VERIFY_CHANNEL_ID);
    if (verifChannel) {
      const warn = isNewAccount(member) ? '\n⚠️ **Compte récent** (moins de 7 jours)' : '';
      const row  = new ActionRowBuilder().addComponents(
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

    // 4. LOG JOIN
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
      { name: 'Tag',    value: member.user.tag, inline: true },
      { name: 'ID',     value: member.id,       inline: true },
      { name: 'Rôles',  value: member.roles.cache.filter(r => r.id !== member.guild.id).map(r => r.name).join(', ') || 'Aucun' },
      { name: 'Membres restants', value: `${member.guild.memberCount}`, inline: true },
    )
    .setTimestamp()
  );
});

// ─── BAN / UNBAN ───────────────────────────────────────────────────────────
client.on('guildBanAdd', async (ban) => {
  const audit  = await ban.guild.fetchAuditLogs({ type: 22, limit: 1 }).catch(() => null);
  const entry  = audit?.entries.first();
  sendLog(ban.guild, new EmbedBuilder()
    .setColor(0xCC0000)
    .setTitle('🔨 Membre banni')
    .addFields(
      { name: 'Tag',      value: ban.user.tag, inline: true },
      { name: 'ID',       value: ban.user.id,  inline: true },
      { name: 'Raison',   value: ban.reason || entry?.reason || 'Aucune' },
      { name: 'Banni par',value: entry?.executor?.tag || 'Inconnu', inline: true },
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

// ─── BUTTON : VÉRIFICATION ─────────────────────────────────────────────────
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

// ─── COMMANDES TEXTE ───────────────────────────────────────────────────────
client.on('messageCreate', async (message) => {
  if (!message.content.startsWith('!') || message.author.bot) return;

  const args = message.content.slice(1).trim().split(/ +/);
  const cmd  = args.shift().toLowerCase();

  // Commandes admin
  const adminCmds = ['lockdown', 'status', 'kick', 'ban', 'clear'];
  if (adminCmds.includes(cmd) && !isAdmin(message.member))
    return message.reply('❌ Tu n\'as pas la permission.');

  // Commandes owner uniquement
  const ownerCmds = ['createserver', 'listservers', 'leaveserver'];
  if (ownerCmds.includes(cmd) && !isOwner(message.author.id))
    return message.reply('❌ Commande réservée au propriétaire du bot.');

  // ── !lockdown on/off
  if (cmd === 'lockdown') {
    if (args[0] === 'on') {
      raidLockdown = true;
      message.reply('🔒 Lockdown activé manuellement.');
    } else if (args[0] === 'off') {
      raidLockdown = false;
      message.reply('🔓 Lockdown désactivé.');
    } else {
      message.reply('Usage : `!lockdown on` ou `!lockdown off`');
    }
    return;
  }

  // ── !status
  if (cmd === 'status') {
    const embed = new EmbedBuilder()
      .setColor(0x5865F2)
      .setTitle('🔒 Status du Bot de Sécurité')
      .addFields(
        { name: '🛡️ Lockdown',        value: raidLockdown ? '🔴 ACTIF' : '🟢 Inactif', inline: true },
        { name: '⏳ En vérification',  value: `${pendingVerif.size} membre(s)`,          inline: true },
        { name: '📊 Joins récents',    value: `${recentJoins.length}`,                   inline: true },
        { name: '⚙️ Seuil raid',       value: `${CONFIG.RAID_THRESHOLD} / ${CONFIG.RAID_WINDOW / 1000}s`, inline: true },
        { name: '🌐 Serveurs',         value: `${client.guilds.cache.size}`,              inline: true },
      )
      .setTimestamp();
    message.reply({ embeds: [embed] });
    return;
  }

  // ── !kick @user [raison]
  if (cmd === 'kick') {
    const target = message.mentions.members.first();
    if (!target) return message.reply('Usage : `!kick @user [raison]`');
    const reason = args.slice(1).join(' ') || 'Aucune raison';
    await target.kick(reason).catch(() => {});
    message.reply(`✅ **${target.user.tag}** a été kické. Raison : ${reason}`);
    return;
  }

  // ── !ban @user [raison]
  if (cmd === 'ban') {
    const target = message.mentions.members.first();
    if (!target) return message.reply('Usage : `!ban @user [raison]`');
    const reason = args.slice(1).join(' ') || 'Aucune raison';
    await target.ban({ reason }).catch(() => {});
    message.reply(`✅ **${target.user.tag}** a été banni. Raison : ${reason}`);
    return;
  }

  // ── !clear [nombre]
  if (cmd === 'clear') {
    const amount = parseInt(args[0]) || 10;
    if (amount < 1 || amount > 100) return message.reply('Entre 1 et 100 messages.');
    const deleted = await message.channel.bulkDelete(amount + 1, true).catch(() => null);
    const reply   = await message.channel.send(`🗑️ **${deleted ? deleted.size - 1 : '?'} messages** supprimés.`);
    setTimeout(() => reply.delete().catch(() => {}), 3000);
    return;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 🌐 CRÉATION DE SERVEURS (owner uniquement)
  // ─────────────────────────────────────────────────────────────────────────

  // ── !createserver [nom]
  if (cmd === 'createserver') {
    if (hasCooldown(message.author.id, 'createserver', 30000))
      return message.reply('⏳ Attends 30 secondes avant de créer un autre serveur.');

    const serverName = args.join(' ') || `Serveur de ${message.author.username}`;

    try {
      const guild = await client.guilds.create({
        name: serverName,
        icon: null,
        defaultMessageNotifications: 1,
        explicitContentFilter: 2,
        channels: [
          { name: 'général',       type: ChannelType.GuildText,  position: 0 },
          { name: 'règles',        type: ChannelType.GuildText,  position: 1 },
          { name: 'annonces',      type: ChannelType.GuildText,  position: 2 },
          { name: 'logs-securite', type: ChannelType.GuildText,  position: 3 },
          { name: 'vocal',         type: ChannelType.GuildVoice, position: 4 },
        ],
        roles: [
          { name: '@everyone', permissions: ['ViewChannel', 'SendMessages', 'ReadMessageHistory', 'Connect', 'Speak'] },
          { name: 'Membre',    color: 0x00AAFF, permissions: ['ViewChannel', 'SendMessages', 'ReadMessageHistory', 'Connect', 'Speak'] },
          { name: 'Modérateur',color: 0xFFAA00, permissions: ['ViewChannel', 'SendMessages', 'KickMembers', 'BanMembers', 'ManageMessages'] },
        ],
        verificationLevel: 2,
        systemChannelFlags: 0,
      });

      // Générer une invitation
      const firstChannel = guild.channels.cache.find(c => c.type === ChannelType.GuildText);
      const invite = firstChannel
        ? await firstChannel.createInvite({ maxAge: 0, maxUses: 0 })
        : null;

      const embed = new EmbedBuilder()
        .setColor(0x00FF88)
        .setTitle('🎉 Serveur créé !')
        .addFields(
          { name: '📛 Nom',       value: guild.name,    inline: true },
          { name: '🆔 ID',        value: guild.id,      inline: true },
          { name: '🔗 Invitation',value: invite ? invite.url : 'Non générée' },
        )
        .setFooter({ text: 'Le bot est propriétaire du serveur.' })
        .setTimestamp();

      message.reply({ embeds: [embed] });
      console.log(`✅ Serveur créé : ${guild.name} (${guild.id})`);
      updatePresence();

    } catch (err) {
      console.error('Erreur création serveur:', err);
      message.reply(`❌ Impossible de créer le serveur : ${err.message}\n> Note : le bot doit être dans moins de 10 serveurs.`);
    }
    return;
  }

  // ── !listservers
  if (cmd === 'listservers') {
    const guilds = client.guilds.cache.map(g => `• **${g.name}** (${g.id}) — ${g.memberCount} membres`);
    const embed  = new EmbedBuilder()
      .setColor(0x5865F2)
      .setTitle(`🌐 Serveurs du bot (${guilds.length}/10)`)
      .setDescription(guilds.join('\n') || 'Aucun serveur.')
      .setTimestamp();
    message.reply({ embeds: [embed] });
    return;
  }

  // ── !leaveserver [id]
  if (cmd === 'leaveserver') {
    const guildId = args[0];
    if (!guildId) return message.reply('Usage : `!leaveserver <id_du_serveur>`');
    const target = client.guilds.cache.get(guildId);
    if (!target) return message.reply('❌ Serveur introuvable.');
    await target.leave().catch(() => {});
    message.reply(`✅ Quitté le serveur **${target.name}**.`);
    updatePresence();
    return;
  }

  // ── !help
  if (cmd === 'help') {
    const embed = new EmbedBuilder()
      .setColor(0x5865F2)
      .setTitle('📋 Commandes du bot')
      .addFields(
        {
          name: '🛡️ Sécurité (Admin)',
          value: [
            '`!lockdown on/off` — Activer/désactiver le lockdown',
            '`!status` — État du bot',
            '`!kick @user [raison]` — Kicker un membre',
            '`!ban @user [raison]` — Bannir un membre',
            '`!clear [1-100]` — Supprimer des messages',
          ].join('\n'),
        },
        {
          name: '🌐 Serveurs (Owner uniquement)',
          value: [
            '`!createserver [nom]` — Créer un serveur',
            '`!listservers` — Lister les serveurs du bot',
            '`!leaveserver <id>` — Quitter un serveur',
          ].join('\n'),
        },
      )
      .setFooter({ text: 'Bot de sécurité Zhaelor' })
      .setTimestamp();
    message.reply({ embeds: [embed] });
  }
});

// ─── LOGIN ─────────────────────────────────────────────────────────────────
client.login(process.env.DISCORD_TOKEN);

