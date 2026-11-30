// Product code imports shared primitives through this boundary.
export {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
  AlertDialogTrigger,
  Button,
  Input,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@huyanxius/ui'

// A route may load the implementation lazily without pulling these primitives into the initial bundle.
export type MaterialsSharedUi = typeof import('./index')
