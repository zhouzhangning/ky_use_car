import { createApp } from 'vue'
import 'element-plus/es/components/message/style/css'
import 'element-plus/es/components/base/style/css'
import './style.css'
import App from './App.vue'
import Icon from './Icon.vue'
import { fail } from './store'
const app = createApp(App)
app.component('Icon', Icon)
app.config.errorHandler = fail
app.mount('#app')
declare module 'vue' {
  export interface GlobalComponents {
    Icon: typeof Icon
  }
}
