export type AppErrorContext =
  | 'load_board'
  | 'add_column'
  | 'rename_column'
  | 'update_wip'
  | 'delete_column'
  | 'add_card'
  | 'update_card'
  | 'delete_card'
  | 'move_card'
  | 'history'
  | 'notifications'
  | 'early_stats'
  | 'sync'

const DEFAULT_MESSAGES: Record<AppErrorContext, string> = {
  load_board: "We couldn't load your board right now. Please try again in a moment.",
  add_column: "We couldn't create that lane right now. Please try again.",
  rename_column: "We couldn't rename that lane right now. Your previous name was restored.",
  update_wip: "We couldn't update that lane limit right now. Your previous limit was restored.",
  delete_column: "We couldn't delete that lane right now. It has been restored.",
  add_card: "We couldn't add that card right now. Please try again.",
  update_card: "We couldn't save your changes to that card right now. Please try again.",
  delete_card: "We couldn't delete that card right now. It has been restored.",
  move_card: "We couldn't save the new card order right now. Please try again.",
  history: "We couldn't load your activity history right now. Please try again.",
  notifications:
    "We couldn't update reminders right now. Please check your notification settings and try again.",
  early_stats: "We couldn't update your early completion count right now.",
  sync: "Some offline changes couldn't be synced. Please try again later.",
}

/**
 * Converts any technical/server/database error into plain, friendly language
 * for end users. Raw error details are logged ONLY during development.
 */
export function getFriendlyAppError(error: unknown, context: AppErrorContext): string {
  if (__DEV__ && error) {
    console.warn(`[app:${context}]`, error)
  }

  const rawMessage =
    error &&
    typeof error === 'object' &&
    'message' in error &&
    typeof (error as { message: unknown }).message === 'string'
      ? (error as { message: string }).message.toLowerCase()
      : ''

  const status =
    error &&
    typeof error === 'object' &&
    'status' in error &&
    typeof (error as { status: unknown }).status === 'number'
      ? (error as { status: number }).status
      : undefined

  if (
    rawMessage.includes('network') ||
    rawMessage.includes('fetch') ||
    rawMessage.includes('timeout') ||
    rawMessage.includes('offline') ||
    rawMessage.includes('connection')
  ) {
    return "You seem to be offline. Please check your internet connection and try again."
  }

  if (status === 429 || rawMessage.includes('rate limit') || rawMessage.includes('too many')) {
    return 'You are moving a little too fast. Please wait a moment and try again.'
  }

  if (status === 401 || rawMessage.includes('jwt expired') || rawMessage.includes('not authenticated')) {
    return 'Your session has expired. Please sign in again to continue.'
  }

  return DEFAULT_MESSAGES[context]
}
