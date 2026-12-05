// On/off settings remembered across launches.

export type Pref = "reading" | "outline" | "sidebar-hidden";

export const pref = (key: Pref) => localStorage.getItem(key) === "1";
export const setPref = (key: Pref, on: boolean) => localStorage.setItem(key, on ? "1" : "");
