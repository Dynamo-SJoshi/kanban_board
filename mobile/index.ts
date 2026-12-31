import { registerRootComponent } from 'expo'
// Register headless WorkManager task BEFORE App mounts so Android can execute
// offline outbox sync even when the app is completely closed.
import './src/lib/backgroundSync'
import App from './App'

registerRootComponent(App)
