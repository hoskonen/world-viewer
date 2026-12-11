{
  Disable refs into patch
  Author: hoskope

  Reads an ID file written by the world viewer ("For xEdit..." in its disable list window). The
  viewer writes one file per winning plugin, so each run adds one plugin's records:

    ; patch: My Patch.esp
    ClefJ's Winterhold.esp:01F3E9 ; aaaCJWDLC2RRDoorLoad1 . Tamriel 27,24

  For each ref it copies the winning record into the patch as an override and sets Initially
  Disabled. Nothing else changes (no enable parent, no Z move), so the refs stay where they are and
  visible in the CK. A ref the patch already overrides only gets the flag.

  Skipped, with the reason:
  - the ref has an enable parent: the parent decides its state and the game ignores its own flag;
  - its winning plugin loads after the patch: the override would lose;
  - it is already initially disabled, not found, or not a placed reference.

  IDs are Plugin.esp:ID (the plugin that placed the ref), which don't depend on the load order and
  work for light plugins. Load-order FormIDs (8 hex digits, as the console shows them) still work
  for old lists, but not for light plugins (FE...).

  A new patch: if the patch named in the file isn't loaded, the script offers to create it (as the
  CK does on its first save), with hoskope as its author. xEdit saves it into the Data folder; under
  MO2 that is Overwrite, so move it into a mod of its own afterwards.

  Install: copy this file into SSEEdit's "Edit Scripts" folder.
  Run: load the plugins (the patch too, if it exists), right-click in the left pane > Apply Script >
  this script, then pick one file. Check the result, run the next file, save (Ctrl+S).
}
unit DisableRefsIntoPatch;

const
  { where the world viewer writes the ID files: xedit\lists in its folder }
  LIST_DIR = 'F:\Modding\DEV\world-viewer\xedit\lists\';
  PATCH_LINE = '; patch:';
  AUTHOR = 'hoskope';    { author of a patch the script creates }

var
  patch: IInterface;
  done, skipped, already: integer;

{ the plugin header's author (CNAM), as the CK writes it }
procedure SetAuthor(f: IInterface);
var hdr: IInterface;
begin
  hdr := ElementByIndex(f, 0);
  if not ElementExists(hdr, 'CNAM') then Add(hdr, 'CNAM', True);
  SetElementEditValues(hdr, 'CNAM', AUTHOR);
end;

function FindFile(name: string): IInterface;
var i: integer;
begin
  Result := nil;
  for i := 0 to FileCount - 1 do
    if SameText(GetFileName(FileByIndex(i)), name) then begin
      Result := FileByIndex(i);
      Exit;
    end;
end;

procedure Skip(line, why: string);
begin
  AddMessage('SKIP  ' + line + '  (' + why + ')');
  Inc(skipped);
end;

{ the last ':' in s, or 0 }
function LastColon(s: string): integer;
var i: integer;
begin
  Result := 0;
  for i := Length(s) downto 1 do
    if Copy(s, i, 1) = ':' then begin
      Result := i;
      Exit;
    end;
end;

{ s is 1 to 8 hex digits (a line that isn't is skipped, not an error that stops the run) }
function IsHex(s: string): boolean;
var i: integer;
begin
  Result := (Length(s) > 0) and (Length(s) <= 8);
  for i := 1 to Length(s) do
    if Pos(UpperCase(Copy(s, i, 1)), '0123456789ABCDEF') = 0 then Result := False;
end;

{ the record an ID names: Plugin.esp:ID, or a load-order FormID; nil with why set if not found }
function RecordOf(id: string; var why: string): IInterface;
var p: integer; f: IInterface; plug, hex: string; v, lofid: cardinal;
begin
  Result := nil;
  p := LastColon(id);
  if p > 0 then hex := Copy(id, p + 1, Length(id)) else hex := id;
  if not IsHex(hex) then begin
    why := 'not an ID: expected Plugin.esp:ID or a load-order FormID in hex';
    Exit;
  end;
  if p > 0 then begin
    plug := Copy(id, 1, p - 1);
    f := FindFile(plug);
    if not Assigned(f) then begin
      why := plug + ' is not loaded';
      Exit;
    end;
    v := StrToInt('$' + hex);
    { the plugin's own records: its master count as the file-relative index }
    Result := RecordByFormID(f, (MasterCount(f) shl 24) or v, True);
    if not Assigned(Result) then why := 'record not found in ' + plug;
    Exit;
  end;
  lofid := StrToInt('$' + hex);
  f := FileByLoadOrder(lofid shr 24);
  if not Assigned(f) then begin
    why := 'no plugin at that load index';
    Exit;
  end;
  Result := RecordByFormID(f, LoadOrderFormIDtoFileFormID(f, lofid), True);
  if not Assigned(Result) then why := 'record not found in ' + GetFileName(f);
end;

procedure DisableOne(id, line: string);
var rec, win, winFile, r: IInterface; why: string;
begin
  why := '';
  rec := RecordOf(id, why);
  if not Assigned(rec) then begin
    Skip(line, why);
    Exit;
  end;
  win := WinningOverride(rec);
  if (Signature(win) <> 'REFR') and (Signature(win) <> 'ACHR') then begin
    Skip(line, Signature(win) + ', not a placed reference');
    Exit;
  end;
  if ElementExists(win, 'XESP') then begin
    Skip(line, 'has an enable parent (' + GetElementEditValues(win, 'XESP\Reference') +
      '): the parent decides its state; disable the parent instead');
    Exit;
  end;
  winFile := GetFile(win);
  if (not Equals(winFile, patch)) and (GetLoadOrder(winFile) > GetLoadOrder(patch)) then begin
    Skip(line, GetFileName(winFile) + ' loads after the patch: the override would lose');
    Exit;
  end;
  if GetIsInitiallyDisabled(win) then begin
    AddMessage('DONE  ' + line + '  (already initially disabled in ' + GetFileName(winFile) + ')');
    Inc(already);
    Exit;
  end;
  if Equals(winFile, patch) then
    r := win
  else begin
    AddRequiredElementMasters(win, patch, False);
    r := wbCopyElementToFile(win, patch, False, True);
  end;
  if not Assigned(r) then begin
    Skip(line, 'could not copy it into the patch');
    Exit;
  end;
  SetIsInitiallyDisabled(r, True);
  AddMessage('OK    ' + id + '  ' + EditorID(BaseRecord(r)) + '  (winner was ' + GetFileName(winFile) + ')');
  Inc(done);
end;

function Initialize: integer;
var dlg: TOpenDialog; lines: TStringList; i, p: integer; s, patchName, path: string;
begin
  Result := 0;
  dlg := TOpenDialog.Create(nil);
  try
    dlg.Title := 'Disable refs into patch: pick an ID file';
    dlg.InitialDir := LIST_DIR;
    dlg.Filter := 'ID lists (*.txt)|*.txt|All files|*.*';
    if not dlg.Execute then begin
      Result := 1;
      Exit;
    end;
    path := dlg.FileName;
  finally
    dlg.Free;
  end;

  lines := TStringList.Create;
  try
    lines.LoadFromFile(path);
    patchName := '';
    for i := 0 to lines.Count - 1 do begin
      s := Trim(lines[i]);
      if SameText(Copy(s, 1, Length(PATCH_LINE)), PATCH_LINE) then begin
        patchName := Trim(Copy(s, Length(PATCH_LINE) + 1, Length(s)));
        Break;
      end;
    end;
    if patchName = '' then
      if not InputQuery('Disable refs into patch', 'The file names no patch. Patch plugin:', patchName) then begin
        Result := 1;
        Exit;
      end;
    patch := FindFile(patchName);
    if not Assigned(patch) then begin
      { a new patch: create it, as the CK does on its first save }
      if MessageDlg(patchName + ' is not loaded.' + #13#10#13#10 +
          'Create it as a new plugin? (If it exists but isn''t loaded, choose No and load it first.)',
          mtConfirmation, [mbYes, mbNo], 0) <> mrYes then begin
        AddMessage('Stopped: ' + patchName + ' is not loaded.');
        Result := 1;
        Exit;
      end;
      patch := AddNewFileName(patchName);
      if not Assigned(patch) then begin
        AddMessage('Could not create ' + patchName + '.');
        Result := 1;
        Exit;
      end;
      SetAuthor(patch);
      AddMessage('Created ' + patchName + ' (author ' + AUTHOR + '). xEdit saves it into the Data folder: under MO2 that is Overwrite; move it into a mod of its own.');
    end;
    AddMessage('Disabling into ' + patchName + ' from ' + path);

    for i := 0 to lines.Count - 1 do begin
      s := Trim(lines[i]);
      if (s = '') or (Copy(s, 1, 1) = ';') or (Copy(s, 1, 1) = '#') then Continue;
      p := Pos(';', s);
      if p > 0 then s := Trim(Copy(s, 1, p - 1));
      DisableOne(s, Trim(lines[i]));
    end;
  finally
    lines.Free;
  end;
  AddMessage(Format('Disabled %d ref(s); %d already disabled; skipped %d. Save the patch (Ctrl+S) to keep the changes.',
    [done, already, skipped]));
end;

end.
