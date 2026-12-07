// npm run build generates this shared, browser-independent gateway module.
import { handleGateway } from '../../.makers/gateway.js'

export default function onRequest({ request }) {
  return handleGateway(request)
}
