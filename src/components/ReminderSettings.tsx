import { useEffect, useState } from 'react'
import { disablePush, enablePush, getPushState, PushDeniedError, sendTestPush, type PushState } from '../sync/push'
import {
  DEFAULT_DAILY_REMINDER,
  DailyReminderSetupError,
  loadDailyReminder,
  saveDailyReminder,
  type DailyReminder,
} from '../sync/dailyReminder'
import { useI18n } from '../i18n/useI18n'

interface ReminderSettingsProps {
  /** Angemeldet bei der automatischen Sicherung: nur dann kennt der Erinnerungsdienst die Aufgaben */
  signedIn: boolean
}

/** Kurze Fehlerbeschreibung, damit sich Probleme beim Einrichten finden lassen */
function errorText(error: unknown): string {
  const { message } = (error ?? {}) as { message?: string }
  return message || String(error)
}

/** Optionen-Karte "Erinnerungen": Benachrichtigungen auf diesem Gerät ein- und ausschalten, Test schicken. */
export function ReminderSettings({ signedIn }: ReminderSettingsProps) {
  const { t } = useI18n()
  const [state, setState] = useState<PushState | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ text: string; warn: boolean } | null>(null)

  useEffect(() => {
    let cancelled = false
    void getPushState().then((next) => !cancelled && setState(next))
    return () => {
      cancelled = true
    }
  }, [])

  async function run(action: () => Promise<void>, success?: string) {
    setBusy(true)
    setMessage(null)
    try {
      await action()
      if (success) setMessage({ text: success, warn: false })
    } catch (error) {
      console.error('Erinnerungen', error)
      setMessage({
        text: error instanceof PushDeniedError ? t.reminders.denied : `${t.reminders.failed} (${errorText(error)})`,
        warn: true,
      })
    } finally {
      setState(await getPushState())
      setBusy(false)
    }
  }

  let content
  if (!signedIn) {
    content = <p className="settings__text">{t.reminders.needsSignIn}</p>
  } else if (state === 'needs-install' || state === 'unsupported' || state === 'denied') {
    const text = { 'needs-install': t.reminders.needsInstall, unsupported: t.reminders.unsupported, denied: t.reminders.denied }
    content = <p className="settings__text settings__status settings__status--warn">{text[state]}</p>
  } else if (state === 'on') {
    content = (
      <>
        <p className="settings__text settings__status">{t.reminders.on}</p>
        <div className="settings__actions">
          <button type="button" className="button button--secondary" disabled={busy} onClick={() => run(sendTestPush, t.reminders.testSent)}>
            {t.reminders.test}
          </button>
          <button type="button" className="button button--secondary" disabled={busy} onClick={() => run(disablePush)}>
            {t.reminders.disable}
          </button>
        </div>
        <DailyReminderField />
      </>
    )
  } else if (state === 'off') {
    content = (
      <div className="settings__actions">
        <button type="button" className="button button--primary" disabled={busy} onClick={() => run(enablePush)}>
          {t.reminders.enable}
        </button>
      </div>
    )
  }

  return (
    <section className="settings__group">
      <h2 className="settings__heading">{t.reminders.heading}</h2>
      <p className="settings__text">{t.reminders.intro}</p>
      {content}
      {message && (
        <p
          className={`settings__text settings__status${message.warn ? ' settings__status--warn' : ''}`}
          role={message.warn ? 'alert' : 'status'}
        >
          {message.text}
        </p>
      )}
    </section>
  )
}

/** Schalter und Uhrzeit für die tägliche Erinnerung an offene Aufgaben (gespeichert in der Cloud) */
function DailyReminderField() {
  const { t } = useI18n()
  const [value, setValue] = useState<DailyReminder | null>(null)
  const [problem, setProblem] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    loadDailyReminder()
      .then((loaded) => !cancelled && setValue(loaded))
      .catch((error: unknown) => {
        if (cancelled) return
        setValue(DEFAULT_DAILY_REMINDER)
        setProblem(error instanceof DailyReminderSetupError ? t.reminders.dailySetup : t.reminders.dailyFailed(errorText(error)))
      })
    return () => {
      cancelled = true
    }
  }, [t])

  async function change(next: DailyReminder) {
    setValue(next)
    setProblem(null)
    try {
      await saveDailyReminder(next)
    } catch (error) {
      console.error('Tägliche Erinnerung', error)
      setProblem(error instanceof DailyReminderSetupError ? t.reminders.dailySetup : t.reminders.dailyFailed(errorText(error)))
    }
  }

  if (!value) return null
  return (
    <div className="daily-reminder">
      <label className="group-switch">
        <span className="daily-reminder__label">
          <span className="daily-reminder__title">{t.reminders.dailyLabel}</span>
          <span className="settings__text">{t.reminders.dailyHint}</span>
        </span>
        <input
          type="checkbox"
          role="switch"
          className="group-switch__input"
          checked={value.enabled}
          onChange={(event) => void change({ ...value, enabled: event.target.checked })}
        />
      </label>
      {value.enabled && (
        <>
          <label className="daily-reminder__time">
            <span>{t.reminders.dailyTime}</span>
            <input
              type="time"
              className="field daily-reminder__input"
              value={value.time}
              required
              onChange={(event) => event.target.value && void change({ ...value, time: event.target.value })}
            />
          </label>
          <p className="settings__text">{t.reminders.dailyNote}</p>
        </>
      )}
      {problem && (
        <p className="settings__text settings__status settings__status--warn" role="alert">
          {problem}
        </p>
      )}
    </div>
  )
}
