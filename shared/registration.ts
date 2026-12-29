export const registrationModes = ['invite', 'public'] as const
export type RegistrationMode = (typeof registrationModes)[number]
export type RegistrationSettings = { mode: RegistrationMode }
