import ChatWindow from '../components/ChatWindow'
import { useParams } from 'react-router-dom'
import './HomePage.css'

function ChatPage() {
  const { chatId } = useParams<{ chatId: string }>()

  return (
    <div
      className="home-page"
      style={{
        padding: 12,
        height: '100dvh',
        minHeight: '100dvh',
        boxSizing: 'border-box',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: 520,
          height: '100%',
          maxHeight: 820,
          padding: 0,
        }}
      >
        <ChatWindow key={chatId} />
      </div>
    </div>
  )
}

export default ChatPage
