// Vector artwork carried over from the Android drawables (ic_security, ic_event_*).
const svg = (body: string, view = 24): string => `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${view} ${view}">${body}</svg>`)}`

export const markIcon = svg('<path fill="#fff" d="M8,12 L30,12 Q34,12 34,16 L34,20 L43,15 L43,33 L34,28 L34,32 Q34,36 30,36 L8,36 Q4,36 4,32 L4,16 Q4,12 8,12 Z"/><circle cx="19" cy="24" r="7" fill="#182432"/><circle cx="19" cy="24" r="3" fill="#fff"/>', 48)
export const cameraIcon = svg('<path fill="#A3DDFF" fill-rule="evenodd" d="M4,6 L16,6 Q18,6 18,8 L18,10 L22,7 L22,17 L18,14 L18,16 Q18,18 16,18 L4,18 Q2,18 2,16 L2,8 Q2,6 4,6 Z M10,9 A3,3 0,1 0,10,15 A3,3 0,1 0,10,9 Z"/>')
export const systemIcon = svg('<path fill="#A3DDFF" fill-rule="evenodd" d="M12,2 L21,6 L21,11 C21,16 17,20 12,22 C7,20 3,16 3,11 L3,6 Z M10,15 L17,8 L15.5,6.5 L10,12 L8,10 L6.5,11.5 Z"/>')
