import { describe, expect, it, vi } from 'vitest'
import { keepPlaying } from './keepPlaying'

function liveVideo() {
  const video = document.createElement('video')
  const play = vi.spyOn(video, 'play').mockResolvedValue(undefined)
  Object.defineProperty(video, 'srcObject', { value: {}, writable: true })
  return { video, play }
}

describe('keepPlaying', () => {
  it('resumes a stream the system paused', () => {
    const { video, play } = liveVideo()
    keepPlaying(video, vi.fn())
    video.dispatchEvent(new Event('pause'))
    expect(play).toHaveBeenCalledTimes(1)
  })

  it('leaves a released video paused', () => {
    const { video, play } = liveVideo()
    keepPlaying(video, vi.fn())
    video.srcObject = null
    video.dispatchEvent(new Event('pause'))
    expect(play).not.toHaveBeenCalled()
  })

  it('reports a resume that fails', async () => {
    const { video, play } = liveVideo()
    const failure = new Error('NotAllowedError')
    play.mockRejectedValue(failure)
    const onError = vi.fn()
    keepPlaying(video, onError)
    video.dispatchEvent(new Event('pause'))
    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith(failure))
  })
})
