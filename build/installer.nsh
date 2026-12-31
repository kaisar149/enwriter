; Windows treats .mwt packages as folders. Add a scoped Explorer verb without
; replacing the default folder action or claiming other directory types.
!define ENWRITER_BOOK_VERB "Software\Classes\Directory\shell\enWriter.Book"
!macro customInstall
  WriteRegStr SHCTX "${ENWRITER_BOOK_VERB}" "" "Open with enWriter"
  WriteRegStr SHCTX "${ENWRITER_BOOK_VERB}" "AppliesTo" 'System.FileName:~>".mwt"'
  WriteRegStr SHCTX "${ENWRITER_BOOK_VERB}" "Icon" '"$appExe",0'
  WriteRegStr SHCTX "${ENWRITER_BOOK_VERB}\command" "" '"$appExe" "%1"'
!macroend

!macro customUnInstall
  DeleteRegKey SHCTX "${ENWRITER_BOOK_VERB}"
!macroend
