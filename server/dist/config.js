export const config = {
    port: Number(process.env.PORT || 3001),
    /** Публичный адрес сервера (для OAuth-callback). В продакшене задайте PUBLIC_URL. */
    publicUrl: (process.env.PUBLIC_URL || 'http://localhost:3001').replace(/\/$/, ''),
    /** Адрес клиента, куда возвращать пользователя после Discord OAuth. */
    clientUrl: (process.env.CLIENT_URL || 'http://localhost:5173').replace(/\/$/, ''),
    discord: {
        clientId: process.env.DISCORD_CLIENT_ID || '',
        clientSecret: process.env.DISCORD_CLIENT_SECRET || '',
        redirectUri: process.env.DISCORD_REDIRECT_URI || `${(process.env.PUBLIC_URL || 'http://localhost:3001').replace(/\/$/, '')}/api/auth/discord/callback`,
    },
    defaultPort: 3001,
    version: '2.0.0',
};
export const discordEnabled = () => !!(config.discord.clientId && config.discord.clientSecret);
