// Android's Share (ACTION_SEND) carries its file in EXTRA_STREAM, which React
// Native's Linking never reports. Rewritten to ACTION_VIEW before React Native
// reads the intent, on a cold start and a warm one, it takes the same path as
// "Open with". Expo autolinking finds this class by its Package import.
package expo.modules.logjampdfrenderer

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import expo.modules.core.interfaces.Package
import expo.modules.core.interfaces.ReactActivityLifecycleListener

class LogjamShareIntentPackage : Package {
  override fun createReactActivityLifecycleListeners(
    activityContext: Context,
  ): List<ReactActivityLifecycleListener> = listOf(
    object : ReactActivityLifecycleListener {
      override fun onCreate(activity: Activity, savedInstanceState: Bundle?) {
        sendAsView(activity.intent)
      }

      // The same Intent object goes on to React Native after this.
      override fun onNewIntent(intent: Intent?): Boolean {
        sendAsView(intent)
        return false
      }
    },
  )

  @Suppress("DEPRECATION")
  private fun sendAsView(intent: Intent?) {
    if (intent?.action != Intent.ACTION_SEND) return
    val stream = intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM) ?: return
    if (stream.scheme != "content") return
    intent.action = Intent.ACTION_VIEW
    intent.setDataAndType(stream, intent.type)
  }
}
