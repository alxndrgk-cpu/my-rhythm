export const ZONE = 'Asia/Irkutsk'
export const START = '2026-12-01'
export const DAY = 86_400_000
export const DEFAULT_REPS = 12
export const MUSCLES = ['Бицепс', 'Грудь', 'Трицепс', 'Ноги', 'Спина', 'Плечи', 'Корпус'] as const
export const EQUIPMENT = ['Без оборудования', 'Гантели', 'Турник', 'Опора'] as const
export type Muscle = typeof MUSCLES[number]
export type Equipment = typeof EQUIPMENT[number]
export type Metric = 'weight' | 'reps' | 'time'
export type Effort = 'easy' | 'normal' | 'hard' | 'too-hard'
export const EFFORT: Record<Effort, string> = { easy: 'Легко', normal: 'Нормально', hard: 'Тяжело', 'too-hard': 'Слишком тяжело' }
export const STATUS = { planned: 'Запланировано', complete: 'Выполнено', partial: 'Частично выполнено', skipped: 'Пропущено', recovery: 'Восстановление' } as const
export type Status = keyof typeof STATUS
export interface Exercise {
  id: string; name: string; group: Muscle; primary: Muscle[]; secondary: Muscle[]; equipment: Equipment[]
  difficulty: 'Начальный' | 'Средний' | 'Высокий'; metric: Metric; multiplier: number
  family: string; technique: string; recovery: string; custom?: boolean
}
export interface Targets { weight: number; reps: number; seconds: number; rest: number }
export interface Prescription extends Targets { exerciseId: string; sets: number }
export interface Program {
  selected: string[]; days: number[]; perWeek: number; minutes: number; recoveryHours: number
  weights: number[]; equipment: Equipment[]; targets: Record<string, Prescription>
  manualChoices: boolean; setupPending?: boolean
}
export interface Reminder { enabled: boolean; time: string }
export interface Preferences { theme: 'dark' | 'light' | 'system'; morning: Reminder; evening: Reminder }
export interface Plan { date: string; status: 'planned' | 'skipped' | 'recovery'; items: Prescription[]; note?: string }
export interface WorkoutSet {
  id: string; planned: Targets; actual: Omit<Targets, 'rest'>; restActual: number | null
  done: boolean; reported?: boolean; effort: Effort | ''; quality: boolean; comment: string
}
export interface WorkoutItem { exercise: Exercise; sets: WorkoutSet[]; plannedSets?: number }
export interface Session {
  id: string; date: string; startedAt: number; endedAt?: number; pausedAt?: number; pausedMs: number
  restUntil?: number; restRemaining?: number; restStartedAt?: number; restDuration?: number; restSetId?: string
  items: WorkoutItem[]; effort: Effort | ''; reserve: number | null; pain: boolean; comment: string
}
export interface History extends Session {
  status: 'complete' | 'partial'; endedAt: number; unconfirmed?: boolean; editRevision?: number
}
export function workoutDayStatus(runs: Pick<History, 'status'>[], plan?: Pick<Plan, 'status'>, hasDraft = false): Status {
  if (runs.some(run => run.status === 'complete')) return 'complete'
  if (runs.length) return 'partial'
  return hasDraft ? 'planned' : plan?.status ?? 'recovery'
}
export const defaultProgram: Program = {
  selected: ['curl', 'pushup-choice'], days: [0, 1, 2, 3, 4, 5, 6], perWeek: 4, minutes: 30,
  recoveryHours: 48, weights: [8], equipment: ['Без оборудования', 'Гантели'], targets: {}, manualChoices: false,
}
export const defaultPreferences: Preferences = {
  theme: 'dark', morning: { enabled: true, time: '09:00' }, evening: { enabled: true, time: '21:00' },
}
export const emptyProgram: Program = {
  ...defaultProgram, selected: [], weights: [], equipment: ['Без оборудования'], manualChoices: true, setupPending: true,
}
export const privatePreferences: Preferences = {
  ...defaultPreferences, morning: { ...defaultPreferences.morning, enabled: false }, evening: { ...defaultPreferences.evening, enabled: false },
}
export function todayAt(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now)
  const find = (type: string) => parts.find(part => part.type === type)?.value
  return `${find('year')}-${find('month')}-${find('day')}`
}
export const dateMs = (date: string) => Date.parse(date + 'T00:00:00Z')
export const addDays = (date: string, days: number) => new Date(dateMs(date) + days * DAY).toISOString().slice(0, 10)
export const daysBetween = (a: string, b: string) => Math.round((dateMs(b) - dateMs(a)) / DAY)
export const weekday = (date: string) => (new Date(dateMs(date)).getUTCDay() + 6) % 7
export const monthStart = (date: string) => date.slice(0, 7) + '-01'
export function shiftMonth(date: string, months: number) {
  const d = new Date(dateMs(monthStart(date)))
  d.setUTCMonth(d.getUTCMonth() + months)
  return d.toISOString().slice(0, 10)
}
export const fmtDate = (date: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('ru-RU', { ...options, timeZone: 'UTC' }).format(new Date(dateMs(date)))
export const newId = () => crypto.randomUUID()
export const numberFmt = (value: number) => new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(value)
export const metricLabel: Record<Metric, string> = { weight: 'Вес и повторения', reps: 'Повторения', time: 'Время' }
