import { tr } from '../i18n'
import type { DataTable, Field } from './types'

export const fieldLabel = (f: Field): string => (f.label ? tr(f.label) : f.name)
export const tableName = (tb: DataTable): string => tr(tb.name)
