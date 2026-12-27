// Android's Share (ACTION_SEND) carries its file in EXTRA_STREAM, which React
// Native's Linking never reports. Rewritten to ACTION_VIEW before React Native
// reads the intent, on a cold start and a warm one, it takes the same path as
// "Open with". Expo autolinking finds this class by its Package import.
//
// Android hands a recreated activity its first intent again (from Recents, or
// after the process was killed in the background): that file was already taken,
// so it is not offered twice.
//
// A new file can reach that recreated activity before React Native can report
// it, and React Native then drops it. So the newest file stays on the activity,
// where Linking.getInitialURL finds it once JS is up; MapScreen's
// `handledIntentUrls` keeps one that was reported too from importing twice.
package expo.modules.logjampdfrenderer

import android.app.Activity
import android.app.Application
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Parcelable
import androidx.activity.ComponentActivity
import expo.modules.core.interfaces.ApplicationLifecycleListener
import expo.modules.core.interfaces.Package
import expo.modules.core.interfaces.ReactActivityLifecycleListener

// Whether the activity being created has saved state. Expo's MainActivity
// calls super.onCreate(null), so the React lifecycle listener is never told;
// only onActivityPreCreated sees it (API 29 and up). Top level: Expo need not
// use one Package instance for both listeners.
private var restored = false

class LogjamShareIntentPackage : Package {
  override fun createApplicationLifecycleListeners(
    context: Context,
  ): List<ApplicationLifecycleListener> = listOf(
    object : ApplicationLifecycleListener {
      override fun onCreate(application: Application) {
        application.registerActivityLifecycleCallbacks(
          object : Application.ActivityLifecycleCallbacks {
            override fun onActivityPreCreated(activity: Activity, savedInstanceState: Bundle?) {
              restored = savedInstanceState != null
            }

            override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {}
            override fun onActivityStarted(activity: Activity) {}
            override fun onActivityResumed(activity: Activity) {}
            override fun onActivityPaused(activity: Activity) {}
            override fun onActivityStopped(activity: Activity) {}
            override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}
            override fun onActivityDestroyed(activity: Activity) {}
          },
        )
      }
    },
  )

  override fun createReactActivityLifecycleListeners(
    activityContext: Context,
  ): List<ReactActivityLifecycleListener> = listOf(
    object : ReactActivityLifecycleListener {
      override fun onCreate(activity: Activity, savedInstanceState: Bundle?) {
        val intent = activity.intent ?: return
        val fromHistory = intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0
        if (!restored && !fromHistory) {
          sendAsView(intent)
        } else if (intent.action == Intent.ACTION_VIEW && intent.data?.scheme == "content") {
          intent.data = null
        }
        // While expo-updates still loads the app, Expo passes a new intent to
        // the activity and to no listener below.
        (activity as? ComponentActivity)?.addOnNewIntentListener { keep(activity, it) }
      }

      // The same Intent object goes on to React Native after this.
      override fun onNewIntent(intent: Intent?): Boolean {
        keep(activityContext as? Activity, intent)
        return false
      }
    },
  )

  private fun keep(activity: Activity?, intent: Intent?) {
    sendAsView(intent)
    if (intent?.action == Intent.ACTION_VIEW && intent.data?.scheme == "content") {
      activity?.intent = intent
    }
  }

  @Suppress("DEPRECATION")
  private fun sendAsView(intent: Intent?) {
    if (intent?.action != Intent.ACTION_SEND) return
    // Any app can send anything here: a bad extra must not crash us.
    val stream = runCatching {
      intent.getParcelableExtra<Parcelable>(Intent.EXTRA_STREAM) as? Uri
    }.getOrNull() ?: return
    if (stream.scheme != "content") return
    intent.action = Intent.ACTION_VIEW
    intent.setDataAndType(stream, intent.type)
  }
}
