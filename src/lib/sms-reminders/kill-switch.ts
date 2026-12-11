/**
 * Global kill switch. Unset, empty, or any value other than the exact string
 * "true" keeps reminders off. Production sets "false". Staging sets "true".
 */
export function smsRemindersEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.SMS_REMINDERS_ENABLED ?? '').trim() === 'true';
}
