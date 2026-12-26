/** The app's name, wherever a person reads it. Renaming the app is this one line. */
export const APP_NAME = 'Leadnest'

/**
 * The address of an icon. Browsers keep an icon for days under its address, so
 * a new drawing at the old address goes on showing the old one: raise the
 * number whenever the files in public/ change.
 */
const ICON_VERSION = 2
export const iconUrl = (file: string) => `/${file}?v=${ICON_VERSION}`
