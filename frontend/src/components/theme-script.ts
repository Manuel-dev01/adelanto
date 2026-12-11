// Shared by the root layout (a server component) and the theme toggle.

export const THEME_KEY = "adelanto.theme";

/** Applies a saved light/dark choice before first paint; with none, CSS follows the system. */
export const THEME_SCRIPT = `try{var t=localStorage.getItem("${THEME_KEY}");if(t==="light"||t==="dark")document.documentElement.dataset.theme=t}catch(e){}`;
