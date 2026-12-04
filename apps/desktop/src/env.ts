/** The desktop app's settings, the only place it reads the environment. */

/** Where the web app lives: the deployed app, unless `OPEN_BOT_URL` names another (such as the local dev server). */
export const APP_URL = process.env.OPEN_BOT_URL ?? "https://openbot.up.railway.app";
