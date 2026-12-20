package com.gathin.cameratest;

import android.Manifest;
import android.app.Activity;
import android.content.*;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.StateListDrawable;
import android.net.Uri;
import android.os.*;
import android.provider.Settings;
import android.text.InputType;
import android.view.*;
import android.view.inputmethod.EditorInfo;
import android.widget.*;
import org.videolan.libvlc.LibVLC;
import org.videolan.libvlc.Media;
import org.videolan.libvlc.MediaPlayer;
import org.videolan.libvlc.util.VLCVideoLayout;
import java.util.*;
import java.util.concurrent.*;

/** Sign-in, MFA, PIN entry and PIN change screens. */
abstract class AuthScreens extends UiKit {
    void authFeedback(String message,boolean working){
        status.setText(message);
        if(authProgress!=null)authProgress.setVisibility(working?View.VISIBLE:View.GONE);
        if(authPrimary!=null){
            authPrimary.setText(working?message:authPrimaryLabel);
            authPrimary.setContentDescription(working?message:authPrimaryLabel);
            updateNumericEntry();
        }
        if(!numericFields.isEmpty()){
            if(working){hideKeyboard();for(int i=0;i<root.getChildCount();i++){View v=root.getChildAt(i);if(v==status||v==authProgress)continue;if(!hiddenAuthViews.containsKey(v))hiddenAuthViews.put(v,v.getVisibility());v.setVisibility(View.GONE);}}
            else{for(java.util.Map.Entry<View,Integer> e:hiddenAuthViews.entrySet())e.getKey().setVisibility(e.getValue());hiddenAuthViews.clear();if(!numericKeys.isEmpty())numericKeys.get(0).requestFocus();}
        }
    }
    void resetAuthFeedback(){
        hiddenAuthViews.clear();
        authPrimary=null;authSecondary=null;authPrimaryLabel=null;authProgress=null;pinBack=null;
    }
    void addAuthProgress(){
        authProgress=new ProgressBar(this,null,android.R.attr.progressBarStyleHorizontal);
        authProgress.setIndeterminate(true);authProgress.setIndeterminateTintList(android.content.res.ColorStateList.valueOf(ACCENT));
        authProgress.setVisibility(View.GONE);
        root.addView(authProgress,new LinearLayout.LayoutParams(-1,dp(5)));
    }
    void authPage(String title,String detail,String stage){
        if("pin".equals(screen)||"settingsPin".equals(screen)||"changePin".equals(screen)||"enroll".equals(screen)||"mfa".equals(screen)){
            numericAuthPage(title,detail,stage);return;
        }
        resetAuthFeedback();authForm=true;primaryAdded=false;numericFields.clear();numericTarget=null;numericKeys.clear();numericEntryLabel=null;keypadAdded=false;
        LinearLayout shell=new LinearLayout(this);shell.setOrientation(LinearLayout.HORIZONTAL);shell.setGravity(Gravity.CENTER_VERTICAL);
        shell.setPadding(dp(30),dp(10),dp(30),dp(10));
        shell.setBackground(new GradientDrawable(GradientDrawable.Orientation.TL_BR,new int[]{0xff213648,0xff101c2a,0xff090f18}));
        LinearLayout brand=new LinearLayout(this);brand.setOrientation(LinearLayout.VERTICAL);brand.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout.LayoutParams bp=new LinearLayout.LayoutParams(0,-1,0.86f);bp.rightMargin=dp(28);shell.addView(brand,bp);
        ImageView mark=new ImageView(this);mark.setImageResource(R.drawable.ic_security);
        mark.setPadding(dp(10),dp(10),dp(10),dp(10));mark.setBackground(glass());
        brand.addView(mark,new LinearLayout.LayoutParams(dp(64),dp(64)));
        TextView word=text("VintLens",34,WHITE);word.setTypeface(android.graphics.Typeface.create("sans-serif-medium",0));word.setPadding(0,dp(14),0,0);brand.addView(word);
        TextView tagline=text("YOUR HOME. ALWAYS IN VIEW.",11,ACCENT);tagline.setLetterSpacing(.13f);tagline.setPadding(0,dp(9),0,dp(12));brand.addView(tagline);
        brand.addView(text("Private live cameras.\nProtected access.",15,MUTED));
        TextView footer=text("●  Encrypted session  ·  Read-only access",11,ACCENT);footer.setPadding(0,dp(20),0,0);brand.addView(footer);
        ScrollView scroll=new ScrollView(this);scroll.setFillViewport(true);
        scroll.setVerticalScrollBarEnabled(false);shell.addView(scroll,new LinearLayout.LayoutParams(0,-1,1.14f));
        root=new LinearLayout(this);root.setOrientation(LinearLayout.VERTICAL);root.setGravity(Gravity.CENTER_VERTICAL);root.setPadding(dp(23),dp(12),dp(23),dp(12));
        root.setBackground(glass());scroll.addView(root,new ScrollView.LayoutParams(-1,-2));
        TextView step=text(stage.toUpperCase(Locale.ROOT),10,ACCENT);step.setLetterSpacing(.13f);root.addView(step);
        TextView heading=text(title,27,WHITE);heading.setTypeface(android.graphics.Typeface.create("sans-serif-medium",0));heading.setPadding(0,dp(3),0,0);root.addView(heading);
        status=text(detail,13,MUTED);status.setPadding(0,dp(5),0,dp(9));root.addView(status);addAuthProgress();
        setContentView(shell);
    }
    void numericAuthPage(String title,String detail,String stage){
        page(title,stage,false);
        authForm=true;primaryAdded=false;numericFields.clear();numericTarget=null;numericKeys.clear();numericEntryLabel=null;keypadAdded=false;
        ScrollView scroll=new ScrollView(this);scroll.setFillViewport(false);scroll.setVerticalScrollBarEnabled(false);
        root.addView(scroll,new LinearLayout.LayoutParams(-1,0,1));
        LinearLayout center=new LinearLayout(this);center.setOrientation(LinearLayout.VERTICAL);center.setGravity(Gravity.CENTER_HORIZONTAL);
        scroll.addView(center,new ScrollView.LayoutParams(-1,-2));
        LinearLayout form=new LinearLayout(this);form.setOrientation(LinearLayout.VERTICAL);form.setPadding(dp(16),dp(9),dp(16),dp(10));form.setBackground(glass());
        int width=Math.min(dp(400),getResources().getDisplayMetrics().widthPixels-dp(52));
        center.addView(form,new LinearLayout.LayoutParams(width,-2));root=form;
        status=text(detail,13,MUTED);status.setPadding(0,0,0,dp(2));root.addView(status);addAuthProgress();
    }
    void selectNumericField(EditText field){
        numericTarget=field;
        for(EditText item:numericFields)item.setSelected(item==field);
        updateNumericEntry();
    }
    int numericLimit(EditText field){
        return "mfa".equals(screen)?10:6;
    }
    void updateNumericEntry(){
        if(numericEntryLabel!=null&&numericTarget!=null)numericEntryLabel.setText(numericTarget.getHint()+" · "+numericTarget.length()+"/"+numericLimit(numericTarget));
        if(authPrimary!=null&&numericTarget!=null&&!"mfa".equals(screen)){
            boolean valid=!busy&&numericTarget.getText().toString().matches("[0-9]{6}");
            authPrimary.setEnabled(valid);
            if(numericKeys.size()==12){
                View down=valid?authPrimary:authSecondary;
                for(int i=9;i<12;i++)numericKeys.get(i).setNextFocusDownId(down==null?View.NO_ID:down.getId());
                if(authSecondary!=null)authSecondary.setNextFocusUpId(valid?authPrimary.getId():numericKeys.get(10).getId());
            }
        }
    }
    void appendDigit(String digit){
        EditText e=numericTarget;
        if(e==null||busy)return;
        if("Clear".equals(digit)){e.setText("");return;}
        if("⌫".equals(digit)){int n=e.length();if(n>0)e.getText().delete(n-1,n);return;}
        if(digit.matches("[0-9]")&&e.length()<numericLimit(e))e.append(digit);
    }
    void addKeypad(){
        if(keypadAdded||numericFields.isEmpty())return;
        keypadAdded=true;
        numericEntryLabel=text("",12,ACCENT);numericEntryLabel.setPadding(dp(3),dp(4),0,0);root.addView(numericEntryLabel);
        String[][] keys={{"1","2","3"},{"4","5","6"},{"7","8","9"},{"Clear","0","⌫"}};
        for(String[] line:keys){
            LinearLayout row=new LinearLayout(this);row.setOrientation(LinearLayout.HORIZONTAL);
            LinearLayout.LayoutParams rp=new LinearLayout.LayoutParams(-1,dp(32));rp.topMargin=dp(4);root.addView(row,rp);
            for(String key:line){
                Button k=makeButton(key,()->appendDigit(key));k.setId(View.generateViewId());k.setTextSize(16);k.setMinHeight(0);k.setMinimumHeight(0);numericKeys.add(k);
                LinearLayout.LayoutParams kp=new LinearLayout.LayoutParams(0,-1,1);kp.setMargins(dp(2),0,dp(2),0);row.addView(k,kp);
            }
        }
        for(int i=0;i<numericKeys.size();i++){
            Button k=numericKeys.get(i);int col=i%3;
            k.setNextFocusLeftId(numericKeys.get(col==0?i:i-1).getId());
            k.setNextFocusRightId(numericKeys.get(col==2?i:i+1).getId());
            k.setNextFocusUpId(i<3?("mfa".equals(screen)?numericFields.get(0).getId():k.getId()):numericKeys.get(i-3).getId());
            if(i+3<numericKeys.size())k.setNextFocusDownId(numericKeys.get(i+3).getId());
        }
        for(int i=0;i<numericFields.size();i++){
            EditText e=numericFields.get(i);e.setNextFocusUpId(numericFields.get(Math.max(0,i-1)).getId());
            e.setNextFocusDownId(i+1<numericFields.size()?numericFields.get(i+1).getId():numericKeys.get(0).getId());
        }
        updateNumericEntry();
    }
    void hideKeyboard(){
        View focus=getCurrentFocus();
        if(focus!=null){android.view.inputmethod.InputMethodManager im=getSystemService(android.view.inputmethod.InputMethodManager.class);
            if(im!=null)im.hideSoftInputFromWindow(focus.getWindowToken(),0);}
    }
    void showLogin(String message){
        loginEmail="";loginPassword="";loginEditor=false;showLoginForm(message);
    }
    void showLoginForm(String message){
        screen="login";busy=false;loginEditor=false;
        if(renewing)authPage("Renew your sign-in.",message.isEmpty()?"Sign in to Vivint again to restart your 30-day session. Your PIN, cameras and settings stay the same.":message,"Renew Vivint sign-in");
        else{sessionUntil=0;authPage("Welcome home.",message.isEmpty()?"Sign in to your Vivint account.":message,"Account access");}
        Button email=button(loginEmail.isEmpty()?"Enter Vivint email":loginEmail,()->editCredential(false));
        Button password=button(loginPassword.isEmpty()?"Enter Vivint password":"Password entered · Edit",()->editCredential(true));
        Button sign=button("Secure sign in  ›",()->{
            if(busy)return;
            String u=loginEmail.trim(),p=loginPassword;
            if(u.isEmpty()||p.isEmpty()){status.setText("Enter your email and password.");return;}
            loginEmail="";loginPassword="";pending=new VivintClient();VivintClient client=pending;
            runAuth(client,()->client.login(u,p));
        });
        email.setBackground(focusBackground());email.setTextColor(WHITE);
        authPrimary=sign;authPrimaryLabel=sign.getText();sign.setBackground(primaryBackground());sign.setTextColor(0xff102031);
        if(renewing)button("Cancel",this::cancelRenew);
        else button("Exit",()->{loginEmail="";loginPassword="";finish();});
        if(loginEmail.isEmpty())email.requestFocus();else if(loginPassword.isEmpty())password.requestFocus();else sign.requestFocus();
    }
    void editCredential(boolean password){
        if(busy)return;
        screen="login";loginEditor=true;
        page(password?"Enter your Vivint password":"Enter your Vivint email","Press Done when finished.",true);
        EditText entry=field(password?"Vivint password":"Vivint email",InputType.TYPE_CLASS_TEXT|(password?InputType.TYPE_TEXT_VARIATION_PASSWORD:InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS));
        entry.setText(password?loginPassword:loginEmail);entry.setSelection(entry.length());
        entry.setImeOptions(EditorInfo.IME_ACTION_DONE|EditorInfo.IME_FLAG_NO_EXTRACT_UI|EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING);
        Runnable done=()->{if(!loginEditor)return;String value=entry.getText().toString();if(password)loginPassword=value;else loginEmail=value.trim();entry.setText("");hideKeyboard();showLoginForm("");};
        button("Done",done);button("Cancel",()->{entry.setText("");hideKeyboard();showLoginForm("");});
        entry.setOnEditorActionListener((v,action,event)->{if(action==EditorInfo.IME_ACTION_DONE){done.run();return true;}return false;});
        entry.requestFocus();entry.post(()->{if(loginEditor&&entry.hasFocus()){android.view.inputmethod.InputMethodManager im=getSystemService(android.view.inputmethod.InputMethodManager.class);if(im!=null)im.showSoftInput(entry,android.view.inputmethod.InputMethodManager.SHOW_IMPLICIT);}});
    }
    String safe(Exception e){
        return e.getClass()==Exception.class&&e.getMessage()!=null?e.getMessage():"Network or device error ("+e.getClass().getSimpleName()+").";
    }
    boolean current(int g){return g==generation&&visible&&!isFinishing()&&!isDestroyed()&&!stopped;}
    void runAuth(VivintClient client,AuthAction action){
        if(busy)return;
        busy=true;authFeedback("Connecting to Vivint…",true);
        final int g=generation;final boolean renewal=renewing;
        worker.execute(()->{
            try{
                if(!action.run()){
                    ui.post(()->{if(current(g))showMfa(client);else client.clear();});return;
                }
                List<VivintClient.Camera> found=client.cameras();
                if(renewal){
                    long until=vault.renew(client);client.clear();
                    ui.post(()->{
                        if(!current(g))return;
                        pending=null;busy=false;renewing=false;grantAfterPin(until);setCameras(found);
                        getSharedPreferences("renewal_notice",MODE_PRIVATE).edit().clear().apply();
                        showGrid();
                        showNotice("Signed in again. Your 30-day session restarted.");
                    });
                    return;
                }
                ui.post(()->{
                    if(!current(g)){client.clear();return;}
                    setCameras(found);showEnrollment(client);
                });
            }catch(Exception e){
                client.clear();String error=safe(e);
                ui.post(()->{if(current(g)){
                    pending=null;
                    // The stored session ended meanwhile: continue as a normal first sign-in.
                    if(renewing&&!vault.exists()){renewing=false;sessionUntil=0;viewUntil=0;}
                    showLogin(error);
                }});
            }
        });
    }
    void showMfa(VivintClient client){
        screen="mfa";busy=false;
        authPage("Verify your identity.","Enter the code from your latest Vivint message.","Two-step verification");
        EditText code=field("Verification code",InputType.TYPE_CLASS_NUMBER|InputType.TYPE_NUMBER_VARIATION_PASSWORD);
        button("Verify",()->{
            if(busy)return;
            String value=code.getText().toString().trim();
            if(!value.matches("[0-9]{4,10}")){status.setText("Enter the numeric verification code.");return;}
            code.setText("");runAuth(client,()->client.verify(value));
        });
        button("Cancel",()->{if(renewing){client.clear();cancelRenew();}else lock("");});code.requestFocus();
    }
    /** Signs in to Vivint again to restart the 30-day session; keeps the PIN, session identity and settings. */
    void showRenew(){
        if(notificationOnly||sessionUntil<=System.currentTimeMillis()||viewUntil<=System.currentTimeMillis()||!vault.exists()){expireView();return;}
        releaseAll();renewing=true;showLogin("");
    }
    void cancelRenew(){
        renewing=false;busy=false;loginEmail="";loginPassword="";loginEditor=false;
        if(pending!=null){pending.clear();pending=null;}
        showGrid();
    }
    void pinStep(String title,String detail,String hint,String action,java.util.function.Consumer<String> submit,Runnable back){
        authPage(title,detail,"Protected access");pinBack=back;
        EditText entry=field(hint,InputType.TYPE_CLASS_NUMBER|InputType.TYPE_NUMBER_VARIATION_PASSWORD);
        entry.setFocusable(false);entry.setCursorVisible(false);entry.setClickable(false);
        button(action,()->{if(busy)return;String value=entry.getText().toString();if(!value.matches("[0-9]{6}"))return;entry.setText("");submit.accept(value);});
        button("Back",back);updateNumericEntry();numericKeys.get(0).requestFocus();
    }
    void showEnrollment(VivintClient client){
        screen="enroll";busy=false;
        pinStep("Create your PIN","Step 1 of 2 · Choose a six-digit security PIN.","New PIN","Continue",
            first->showEnrollmentConfirm(client,first,""),()->lock(""));
    }
    void showEnrollmentConfirm(VivintClient client,String first,String message){
        screen="enroll";busy=false;
        pinStep("Confirm your PIN",message.isEmpty()?"Step 2 of 2 · Re-enter your six-digit PIN.":message,"Confirm PIN","Activate 30-day session",again->{
            if(!first.equals(again)){showEnrollmentConfirm(client,first,"PINs do not match. Try again.");return;}
            busy=true;pinBack=null;authFeedback("Saving your PIN…",true);int g=generation;
            worker.execute(()->{
                try{
                    if(g!=generation)throw new Exception("Sign-in cancelled.");
                    vault.enroll(client,first);client.clear();long until=vault.checkPin(first);
                    ui.post(()->{if(!current(g))return;pending=null;busy=false;grantAfterPin(until);if(alerts.enabled())AlertService.start(this);openRequested();});
                }catch(Exception e){client.clear();String error=safe(e);ui.post(()->{if(current(g)){pending=null;cameras.clear();entry(error);}});}
            });
        },()->showEnrollment(client));
    }
    void showPin(String message){
        screen="pin";busy=false;
        authPage("Welcome back.",message.isEmpty()?"Enter your six-digit PIN to unlock live cameras.":message,"Protected access");
        EditText pin=field("Security PIN",InputType.TYPE_CLASS_NUMBER|InputType.TYPE_NUMBER_VARIATION_PASSWORD);
        button("Unlock cameras  ›",()->{
            if(busy)return;
            String value=pin.getText().toString();
            if(!value.matches("[0-9]{6}")){status.setText("Enter your six-digit PIN.");return;}
            pin.setText("");busy=true;authFeedback("Checking PIN…",true);
            int g=generation;
            worker.execute(()->{
                try{
                    long until=vault.checkPin(value);
                    ui.post(()->{if(current(g)&&"pin".equals(screen))authFeedback("PIN accepted · Loading cameras…",true);});
                    List<VivintClient.Camera> found=vault.cameraInventory(true);
                    ui.post(()->{
                        if(!current(g))return;
                        setCameras(found);grantAfterPin(until);busy=false;
                        if(alerts.enabled())AlertService.start(this);
                        openRequested();
                    });
                }catch(Exception e){
                    String error=safe(e);
                    ui.post(()->{
                        if(!current(g))return;
                        if(!vault.exists()){AlertService.stop(this);showLogin(error);}
                        else showPin(error);
                    });
                }
            });
        });
        button("Sign out / Forgot PIN",this::confirmSignOut);
        button("Exit",this::finish);pin.setFocusable(false);pin.setCursorVisible(false);if(!numericKeys.isEmpty())numericKeys.get(0).requestFocus();
    }
    void confirmSignOut(){
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("Forget this TV's session?")
            .setMessage("This stops monitoring and requires your Vivint password and verification again. It does not change your Vivint account.")
            .setNegativeButton("Cancel",null).setPositiveButton("Sign out",(d,w)->{
                if("settings".equals(screen)&&settingsUntil<=SystemClock.elapsedRealtime())return;
                invalidate();sessionUntil=0;alerts.put("enabled",false);AlertService.stop(this);vault.clear();new AlertExtras(this).clear();
                java.io.File[] thumbs=new java.io.File(getCacheDir(),"activity-thumbs").listFiles();if(thumbs!=null)for(java.io.File f:thumbs)f.delete();
                showLogin("Signed out.");
            }).show();
    }
    void verifySettings(){
        if(sessionUntil<=System.currentTimeMillis()||viewUntil<=System.currentTimeMillis()){expireView();return;}
        releaseAll();screen="settingsPin";busy=false;
        authPage("Protected settings","Enter your PIN to change security, account or camera preferences.","Settings access");
        EditText pin=field("Security PIN",InputType.TYPE_CLASS_NUMBER|InputType.TYPE_NUMBER_VARIATION_PASSWORD);
        button("Continue",()->{
            if(busy)return;String value=pin.getText().toString();
            if(!value.matches("[0-9]{6}")){status.setText("Enter your six-digit PIN.");return;}
            pin.setText("");busy=true;authFeedback("Checking PIN…",true);int gen=generation;
            worker.execute(()->{
                try{long until=vault.checkPin(value);ui.post(()->{
                    if(!current(gen)||!"settingsPin".equals(screen))return;
                    grantAfterPin(until);settingsUntil=SystemClock.elapsedRealtime()+300000L;busy=false;showSettings();
                });}catch(Exception e){ui.post(()->{if(current(gen)&&"settingsPin".equals(screen)){busy=false;authFeedback(safe(e),false);if(!vault.exists()||safe(e).contains("Locked")||safe(e).contains("PIN locked"))lock(safe(e));}});}
            });
        });
        button("Cancel",this::showGrid);pin.setFocusable(false);pin.setCursorVisible(false);if(!numericKeys.isEmpty())numericKeys.get(0).requestFocus();resetIdle();
    }
    void showChangePin(){
        if(settingsUntil<=SystemClock.elapsedRealtime()){settingsCategory="Security";verifySettings();return;}
        if(!unlocked("changePin","Change PIN","Verify your current PIN.",true))return;
        ui.removeCallbacks(settingsExpiry);ui.postDelayed(settingsExpiry,Math.max(1,settingsUntil-SystemClock.elapsedRealtime()));
        pinStep("Current PIN","Step 1 of 3 · Enter your current PIN.","Current PIN","Continue",old->showNewPinStep(old),this::showSettings);
    }
    void showNewPinStep(String old){
        if(settingsUntil<=SystemClock.elapsedRealtime()){verifySettings();return;}
        pinStep("New PIN","Step 2 of 3 · Choose a new six-digit PIN.","New PIN","Continue",next->showChangePinConfirm(old,next,""),this::showChangePin);
    }
    void showChangePinConfirm(String old,String next,String message){
        if(settingsUntil<=SystemClock.elapsedRealtime()){verifySettings();return;}
        pinStep("Confirm new PIN",message.isEmpty()?"Step 3 of 3 · Re-enter your new PIN.":message,"Confirm PIN","Save new PIN",again->{
            if(!next.equals(again)){showChangePinConfirm(old,next,"PINs do not match. Try again.");return;}
            busy=true;pinBack=null;authFeedback("Updating PIN…",true);int g=generation;
            worker.execute(()->{
                try{long until=vault.changePin(old,next);ui.post(()->{
                    if(!current(g)||!"changePin".equals(screen))return;
                    busy=false;grantAfterPin(until);settingsUntil=SystemClock.elapsedRealtime()+300000L;showSettings();status.setText("PIN changed successfully. Your session expiration is unchanged.");
                });}catch(Exception e){String error=safe(e);ui.post(()->{
                    if(!current(g)||!"changePin".equals(screen))return;busy=false;
                    if(!vault.exists()||error.contains("Locked for five minutes")||error.contains("PIN locked"))lock(error);
                    else{showChangePin();status.setText(error);}
                });}
            });
        },()->showNewPinStep(old));
    }
}
