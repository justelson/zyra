// Only explicit target rejections. Never resubmit a timeout, lost ack or uncertain receipt.
export const serverRejectedSteer = 'Steering requires the exact active turn.'
export function isRejectedSteerTarget(reason?: string) {
    return reason === 'The turn has ended. Send this message as a new turn instead.'
        || reason === 'The active turn changed. Your message was not sent. Use Send next instead.'
        || reason === 'The turn is still starting. Use Send next until it is ready.'
        || reason === serverRejectedSteer
}
