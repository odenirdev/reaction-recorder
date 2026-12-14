import Capacitor
import UIKit

/// Bridge view controller that registers the app's in-repo plugins.
class MainViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(NativeAudioPlugin())
    }
}
