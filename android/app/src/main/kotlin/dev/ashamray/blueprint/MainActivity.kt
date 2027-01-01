package dev.ashamray.blueprint

import android.os.Bundle
import androidx.activity.enableEdgeToEdge
import com.getcapacitor.BridgeActivity

class MainActivity : BridgeActivity() {
    // Android 15 draws the page under the system bars by itself. An older one insets the window for them while
    // Capacitor still hands the page their insets, so the page would leave the room twice (client-architecture.md §12).
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Not before, when the window would be built under the launch theme and keep its action bar.
        enableEdgeToEdge()
    }
}
