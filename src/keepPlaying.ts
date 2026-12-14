/**
 * Resumes a live stream's <video> whenever something else pauses it. iOS pauses the camera
 * element when the native mic reconfigures the audio session, and never resumes it.
 */
export function keepPlaying(video: HTMLVideoElement, onError: (e: unknown) => void): void {
  video.addEventListener('pause', () => {
    if (video.srcObject) video.play().catch(onError)
  })
}
