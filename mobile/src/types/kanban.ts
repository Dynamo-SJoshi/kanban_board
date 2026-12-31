export type Classification = string

export type Card = {
  id: string
  title: string
  description?: string
  due?: string
  classification: Classification
  position: number
  progress?: string
}

/**
 * Allows `null` as an explicit "clear field" sentinel so callers can reliably
 * clear `description` or `due` without colliding with omitted (`undefined`) fields.
 */
export type CardUpdateInput = {
  title?: string
  classification?: Classification
  description?: string | null
  due?: string | null
  progress?: string
}

export type Column = {
  id: string
  title: string
  accent: string
  position: number
  wipLimit?: number
  cards: Card[]
}

export type BoardRow = {
  id: string
  title: string
}

export type ColumnRow = {
  id: string
  title: string
  accent: string
  position: number
  wip_limit?: number | null
}

export type CardRow = {
  id: string
  column_id: string
  title: string
  description: string | null
  due: string | null
  classification: string
  position: number
}

export type ActivityLog = {
  id: string
  board_id: string
  user_id: string
  card_title: string
  action:
    | 'created'
    | 'moved'
    | 'deleted'
    | 'column_created'
    | 'column_renamed'
    | 'column_wip_updated'
    | 'column_deleted'
    | (string & {})
  details: {
    from_column?: string
    to_column?: string
    [key: string]: unknown
  } | null
  created_at: string
}

export const PROGRESS_OPTIONS = [
  'Yet to be started',
  '1/4',
  '1/2',
  '3/4',
  'Done',
] as const

export const CLASSIFICATION_OPTIONS = [
  'Planning',
  'Design',
  'Build',
  'QA',
  'Blocked',
] as const

// Parses JSON-stored custom metadata (due date, description, progress)
// to stay 100% compatible with the live web app's Supabase `cards` table.
export function parseCardMetadata(row: CardRow): Card {
  const rawDescription = typeof row.description === 'string' ? row.description.trim() : ''
  const columnDue =
    typeof row.due === 'string' && row.due.trim() ? row.due.trim() : undefined

  let description = rawDescription
  let due: string | undefined = columnDue
  let progress = 'Yet to be started'

  if (rawDescription.startsWith('{') && rawDescription.endsWith('}')) {
    try {
      const parsed: unknown = JSON.parse(rawDescription)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>
        description =
          typeof record.description === 'string' ? record.description.trim() : ''
        const jsonDue =
          typeof record.due === 'string' && record.due.trim()
            ? record.due.trim()
            : undefined
        // Prefer non-empty JSON due, otherwise fall back to DB column `due`
        due = jsonDue ?? columnDue
        progress =
          typeof record.progress === 'string' && record.progress.trim()
            ? record.progress.trim()
            : 'Yet to be started'
      }
    } catch {
      // Fallback to raw string if not valid JSON
    }
  }

  return {
    id: row.id,
    title: row.title,
    description: description || undefined,
    due: due || undefined,
    classification: typeof row.classification === 'string' ? row.classification.trim() : 'Planning',
    position: row.position,
    progress,
  }
}

// Packages custom metadata into the JSON format expected by the shared `cards` table.
export function serializeCardMetadata(
  description?: string | null,
  due?: string | null,
  progress?: string,
): string {
  return JSON.stringify({
    description: typeof description === 'string' ? description.trim() : '',
    due: typeof due === 'string' ? due.trim() : '',
    progress: typeof progress === 'string' && progress.trim() ? progress.trim() : 'Yet to be started',
  })
}

export function mapBoardRowsToColumns(
  columnRows: ColumnRow[],
  cardRows: CardRow[],
): Column[] {
  const cardsByColumn = new Map<string, Card[]>()

  for (const row of cardRows) {
    const list = cardsByColumn.get(row.column_id) ?? []
    list.push(parseCardMetadata(row))
    cardsByColumn.set(row.column_id, list)
  }

  return columnRows
    .slice()
    .sort((a, b) => a.position - b.position)
    .map((col) => ({
      id: col.id,
      title: col.title,
      accent: col.accent,
      position: col.position,
      wipLimit: col.wip_limit ?? undefined,
      cards: (cardsByColumn.get(col.id) ?? []).sort((a, b) => a.position - b.position),
    }))
}
