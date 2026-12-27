/** The app's name, wherever a person reads it. Renaming the app is this one line. */
export const APP_NAME = 'Leadnest'

/** Whose desk this is, on the sign-in page and in the browser tab. One setting per installation. */
export const BUSINESS_NAME = process.env.NEXT_PUBLIC_BUSINESS_NAME || 'Don Cabello'

/**
 * The address of an icon. Browsers keep an icon for days under its address, so
 * a new drawing at the old address goes on showing the old one: raise the
 * number whenever the files in public/ change.
 */
const ICON_VERSION = 2
export const iconUrl = (file: string) => `/${file}?v=${ICON_VERSION}`
