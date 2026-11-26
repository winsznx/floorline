import { AudioInputSource, CreateStartUpPageContainer, TextContainerProperty, waitForEvenAppBridge } from '@evenrealities/even_hub_sdk'

const bridge = await waitForEvenAppBridge()
const text = new TextContainerProperty({
  xPosition: 0, yPosition: 0, width: 576, height: 288, borderWidth: 0, borderColor: 5, paddingLength: 8,
  containerID: 1, containerName: 'main', content: 'FLOORLINE PROBE', isEventCapture: 1,
})
const created = await bridge.createStartUpPageContainer(
  new CreateStartUpPageContainer({
    containerTotalNum: 1,
    textObject: [text],
    menuObject: { menuItems: [{ itemName: 'Report update', itemID: 11 }, { itemName: 'Complete', itemID: 12 }] },
  }),
)
console.log('PROBE_CREATED', created)
let bytes = 0
let frames = 0
bridge.onEvenHubEvent((event) => {
  if (event.audioEvent) {
    bytes += event.audioEvent.audioPcm.length
    frames += 1
    return
  }
  console.log('PROBE_EVENT', JSON.stringify(event.jsonData ?? {}))
  if (event.menuItemClickEvent) console.log('PROBE_MENU', event.menuItemClickEvent.itemID)
  if (event.textEvent?.eventType === 2) {
    void bridge.audioControl(true, AudioInputSource.Glasses).then((ok) => console.log('PROBE_AUDIO_START', ok))
  }
  if (event.textEvent?.eventType === 1) {
    void bridge.audioControl(false).then((ok) => console.log('PROBE_AUDIO_STOP', ok, 'frames', frames, 'bytes', bytes))
  }
})
