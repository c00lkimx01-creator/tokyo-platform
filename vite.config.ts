import { defineConfig } from 'vite'

// Keep the renderer cacheable independently from the station model.
export default defineConfig({
  build:{
    rolldownOptions:{
      output:{
        codeSplitting:{
          groups:[
            {name:'three-core',test:/three\.core\.js$/,priority:2},
            {name:'three-renderer',test:/three\.module\.js$/,priority:1}
          ]
        }
      }
    }
  }
})
