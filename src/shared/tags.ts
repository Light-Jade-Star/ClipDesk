export interface Tag {
  id: number
  name: string
  color: string | null
}

export interface TagWithUsage extends Tag {
  usage: number
}
