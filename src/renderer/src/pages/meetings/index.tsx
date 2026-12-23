import './meetings.css'
import { Detail } from './detail'
import { Library } from './library'

export default function Page({ id }: { id?: string }) {
  return id ? <Detail key={id} id={decodeURIComponent(id)} /> : <Library />
}
