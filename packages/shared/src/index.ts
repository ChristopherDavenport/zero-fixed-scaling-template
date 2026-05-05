export type Note = {
  id: string
  userId: string
  title: string
  body: string
  createdAt: Date
  updatedAt: Date
}

export type NewNoteInput = {
  title: string
  body: string
}

export type ApiError = {
  error: string
  message: string
}

export type Health = {
  status: 'ok'
  uptime: number
}
