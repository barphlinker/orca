package expo.modules.orcamobilewebshell;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.graphics.Rect;
import android.text.InputType;
import android.view.ActionMode;
import android.view.Menu;
import android.view.MenuItem;
import android.view.View;
import android.webkit.WebView;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
import android.view.inputmethod.InputMethodManager;
import java.util.Locale;

final class MobileWebShellSelectionView extends WebView {
  interface SelectionActionListener {
    void onSelectionAction(String action);
  }

  private static final int MENU_ID_SIDE_ASK = 0x4F524301;
  private static final int MENU_ID_REPLY = 0x4F524302;

  private int activeSelections;
  private int previousLayerType;
  private boolean editing;
  private boolean protectedLayer;
  private boolean quotableSelection;
  private String uiLanguage = "";
  private SelectionActionListener selectionActionListener;

  MobileWebShellSelectionView(Context context) {
    super(context);
  }

  void setSelectionActionListener(SelectionActionListener listener) {
    this.selectionActionListener = listener;
  }

  void updateSelectionQuoteState(boolean quotable, String language) {
    this.quotableSelection = quotable;
    this.uiLanguage = language != null ? language : "";
  }

  void copyTextToClipboard(String text) {
    if (text == null || text.isEmpty()) return;
    ClipboardManager clipboard =
      (ClipboardManager) getContext().getSystemService(Context.CLIPBOARD_SERVICE);
    if (clipboard != null) {
      clipboard.setPrimaryClip(ClipData.newPlainText("Orca selection", text));
    }
  }

  void requestSoftKeyboard() {
    requestFocus();
    Runnable show = () -> {
      InputMethodManager imm =
        (InputMethodManager) getContext().getSystemService(Context.INPUT_METHOD_SERVICE);
      if (imm != null) {
        imm.showSoftInput(MobileWebShellSelectionView.this, InputMethodManager.SHOW_IMPLICIT);
      }
    };
    post(show);
    postDelayed(show, 80L);
  }

  private String resolveSideAskLabel() {
    String lang = uiLanguage != null && !uiLanguage.isEmpty()
      ? uiLanguage
      : Locale.getDefault().toLanguageTag();
    String lower = lang.toLowerCase(Locale.US);
    if (lower.startsWith("zh-hant") || lower.startsWith("zh-tw") || lower.startsWith("zh-hk") || lower.startsWith("zh-mo")) {
      return "\u5074\u908A\u554F"; // 側邊問
    }
    if (lower.startsWith("zh")) {
      return "\u4FA7\u8FB9\u95EE"; // 侧边问
    }
    return "Ask aside";
  }

  private String resolveReplyLabel() {
    String lang = uiLanguage != null && !uiLanguage.isEmpty()
      ? uiLanguage
      : Locale.getDefault().toLanguageTag();
    String lower = lang.toLowerCase(Locale.US);
    if (lower.startsWith("zh-hant") || lower.startsWith("zh-tw") || lower.startsWith("zh-hk") || lower.startsWith("zh-mo")) {
      return "\u56DE\u8986"; // 回覆
    }
    if (lower.startsWith("zh")) {
      return "\u56DE\u590D"; // 回复
    }
    return "Reply";
  }

  private void populateSelectionQuoteMenu(Menu menu) {
    menu.removeItem(MENU_ID_SIDE_ASK);
    menu.removeItem(MENU_ID_REPLY);
    if (!quotableSelection) return;
    MenuItem sideAskItem = menu.add(Menu.NONE, MENU_ID_SIDE_ASK, 0, resolveSideAskLabel());
    sideAskItem.setShowAsAction(MenuItem.SHOW_AS_ACTION_ALWAYS);
    MenuItem replyItem = menu.add(Menu.NONE, MENU_ID_REPLY, 1, resolveReplyLabel());
    replyItem.setShowAsAction(MenuItem.SHOW_AS_ACTION_ALWAYS);
  }

  @Override
  public InputConnection onCreateInputConnection(EditorInfo info) {
    InputConnection connection = super.onCreateInputConnection(info);
    editing = hasFocus() && connection != null && info.inputType != InputType.TYPE_NULL;
    updateLayer();
    return connection;
  }

  @Override
  protected void onFocusChanged(boolean focused, int direction, Rect previous) {
    super.onFocusChanged(focused, direction, previous);
    if (!focused) {
      editing = false;
      updateLayer();
    }
  }

  private void updateLayer() {
    boolean protect = editing || activeSelections > 0;
    if (protect == protectedLayer) return;
    if (protect) {
      previousLayerType = getLayerType();
      // Both insertion and selection magnifiers need a dedicated GPU readback texture.
      setLayerType(View.LAYER_TYPE_HARDWARE, null);
    } else {
      setLayerType(previousLayerType, null);
    }
    protectedLayer = protect;
  }

  @Override
  public ActionMode startActionMode(ActionMode.Callback callback) {
    return startActionMode(callback, ActionMode.TYPE_PRIMARY);
  }

  @Override
  public ActionMode startActionMode(ActionMode.Callback callback, int type) {
    return super.startActionMode(new ActionMode.Callback2() {
      private boolean holdsLayer;

      @Override
      public boolean onCreateActionMode(ActionMode mode, Menu menu) {
        activeSelections++;
        updateLayer();
        holdsLayer = true;
        boolean accepted = false;
        try {
          accepted = callback.onCreateActionMode(mode, menu);
          if (accepted) {
            populateSelectionQuoteMenu(menu);
          }
          return accepted;
        } finally {
          if (!accepted) releaseLayer();
        }
      }

      @Override
      public boolean onPrepareActionMode(ActionMode mode, Menu menu) {
        boolean updated = callback.onPrepareActionMode(mode, menu);
        populateSelectionQuoteMenu(menu);
        return updated || quotableSelection;
      }

      @Override
      public boolean onActionItemClicked(ActionMode mode, MenuItem item) {
        int id = item.getItemId();
        if (id == MENU_ID_SIDE_ASK || id == MENU_ID_REPLY) {
          String action = id == MENU_ID_REPLY ? "reply" : "sideAsk";
          SelectionActionListener listener = selectionActionListener;
          if (listener != null) {
            listener.onSelectionAction(action);
          }
          // Let the renderer consume the live selection/tab before tearing down ActionMode.
          postDelayed(mode::finish, 120L);
          if (id == MENU_ID_REPLY) {
            requestSoftKeyboard();
          }
          return true;
        }
        return callback.onActionItemClicked(mode, item);
      }

      @Override
      public void onGetContentRect(ActionMode mode, View view, Rect rect) {
        if (callback instanceof ActionMode.Callback2) {
          // SAFETY: the content-rectangle callback is guarded by its runtime type.
          ((ActionMode.Callback2) callback).onGetContentRect(mode, view, rect);
        } else {
          super.onGetContentRect(mode, view, rect);
        }
      }

      @Override
      public void onDestroyActionMode(ActionMode mode) {
        try {
          callback.onDestroyActionMode(mode);
        } finally {
          releaseLayer();
        }
      }

      private void releaseLayer() {
        if (!holdsLayer) return;
        holdsLayer = false;
        activeSelections--;
        updateLayer();
      }
    }, type);
  }
}
