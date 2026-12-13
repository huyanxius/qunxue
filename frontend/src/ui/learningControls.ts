import { workspaceControls } from './workspaceControls'
import './learning-controls.css'

// Loaded with the course and classroom entries, not the application shell.
export const learningControls = {
  form: 'qx-learning-form',
  field: `${workspaceControls.nativeField} qx-learning-field`,
  actions: 'qx-learning-actions',
  textButton: 'qx-learning-text-button',
  hint: 'qx-learning-hint',
  tabs: 'qx-learning-tabs',
} as const
