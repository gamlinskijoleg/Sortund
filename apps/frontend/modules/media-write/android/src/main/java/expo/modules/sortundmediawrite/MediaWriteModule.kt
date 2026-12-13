package expo.modules.sortundmediawrite

import android.app.Activity
import android.content.ContentUris
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Process
import android.provider.MediaStore
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File

/**
 * Writes tags into audio files that belong to other apps (downloads, Telegram, ...).
 *
 * Since Android 11 scoped storage forbids that unless the user allows it for the given files
 * through the system dialog started by MediaStore.createWriteRequest. After that the file is
 * rewritten in place through its MediaStore row, so it keeps its id (and with it favourites,
 * edits and playlists) and no copy is created.
 */
class MediaWriteModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  private var pendingRequest: Promise? = null

  private fun audioUri(assetId: String): Uri {
    val id = assetId.toLongOrNull()
      ?: throw WriteFailedException("Invalid audio asset id.")
    return ContentUris.withAppendedId(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, id)
  }

  private fun hasAccess(uri: Uri): Boolean =
    context.checkUriPermission(
      uri,
      Process.myPid(),
      Process.myUid(),
      Intent.FLAG_GRANT_WRITE_URI_PERMISSION
    ) == PackageManager.PERMISSION_GRANTED

  override fun definition() = ModuleDefinition {
    Name("SortundMediaWrite")

    /** The write request exists from Android 11 (API 30). */
    Function("isSupported") {
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
    }

    Function("hasWriteAccess") { assetId: String ->
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && hasAccess(audioUri(assetId))
    }

    /** Shows the system dialog for the files; resolves true when the user allowed it. */
    AsyncFunction("requestWriteAccess") { assetIds: List<String>, promise: Promise ->
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
        promise.resolve(false)
        return@AsyncFunction
      }
      if (pendingRequest != null) {
        throw WriteRequestInProgressException()
      }
      val uris = assetIds.map { audioUri(it) }
      if (uris.all { hasAccess(it) }) {
        promise.resolve(true)
        return@AsyncFunction
      }
      val request = MediaStore.createWriteRequest(context.contentResolver, uris)
      pendingRequest = promise
      try {
        appContext.throwingActivity.startIntentSenderForResult(
          request.intentSender,
          REQUEST_CODE,
          null,
          0,
          0,
          0
        )
      } catch (e: Exception) {
        pendingRequest = null
        throw WriteRequestFailedException(e)
      }
    }

    /** Replaces the file's content with the bytes of `sourcePath` (a file:// URI or a path). */
    AsyncFunction("writeFromFile") { assetId: String, sourcePath: String ->
      val path = Uri.parse(sourcePath).path ?: sourcePath
      val source = File(path)
      if (!source.isFile || source.length() <= 0L) {
        throw WriteFailedException("The tagged source file is missing or empty.")
      }
      // Open the source BEFORE opening MediaStore with "wt" (truncate), so a missing/unreadable
      // temp file can never wipe the user's original audio file to 0 bytes.
      source.inputStream().use { input ->
        val output = context.contentResolver.openOutputStream(audioUri(assetId), "wt")
          ?: throw WriteFailedException("The audio file could not be opened for writing.")
        output.use { out ->
          input.copyTo(out)
          out.flush()
        }
      }
    }

    OnActivityResult { _, payload ->
      if (payload.requestCode == REQUEST_CODE) {
        pendingRequest?.resolve(payload.resultCode == Activity.RESULT_OK)
        pendingRequest = null
      }
    }

    OnDestroy {
      pendingRequest?.resolve(false)
      pendingRequest = null
    }
  }

  companion object {
    private const val REQUEST_CODE = 7361
  }
}

internal class WriteRequestInProgressException :
  CodedException("ERR_WRITE_REQUEST_IN_PROGRESS", "Another write request is already shown.", null)

internal class WriteRequestFailedException(cause: Throwable) :
  CodedException("ERR_WRITE_REQUEST_FAILED", "Could not show the write request: ${cause.message}", cause)

internal class WriteFailedException(message: String) :
  CodedException("ERR_WRITE_FAILED", message, null)
